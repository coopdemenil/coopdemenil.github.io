// Apps Script de l'app Coop : lit les Google Docs des commissions et tient le planning des permanences.
//
// Il tourne avec le compte de la coopérative, qui a accès aux docs et au Sheet du planning.
// - ?doc=<id>                                         → contenu d'un doc rangé dans le dossier FOLDER_ID
// - ?action=planning                                  → inscriptions d'aujourd'hui aux 30 jours suivants
// - ?action=signup&date=AAAA-MM-JJ&shift=14&name=…    → inscrit, puis renvoie la liste à jour
// - ?action=cancel&date=AAAA-MM-JJ&shift=14&name=…    → désinscrit, puis renvoie la liste à jour
// - ?action=delivery&date=…&shift=14&time=15:30&label=…&name=…   → ajoute une livraison au créneau
// - ?action=undelivery&date=…&shift=14&time=15:30&label=…        → retire cette livraison
// Toutes les actions du planning renvoient { signups, deliveries }.
// - ?action=events                                    → évènements de l'agenda Google de la coopérative, 31 jours,
//                                                        chacun avec sa description et son équipe (pseudos des participants)
// - ?action=join&event=<clé>&name=…&role=Bar  /  ?action=leave&event=<clé>&name=…   → participer (avec un rôle) / ne plus participer
//
// Installation et mise à jour (depuis le compte de la coopérative) : voir le README,
// « Articles des commissions » et « Planning des permanences ».

const FOLDER_ID = 'COLLER_ICI_L_IDENTIFIANT_DU_DOSSIER';
const PLANNING_SHEET_ID = 'COLLER_ICI_L_IDENTIFIANT_DU_SHEET_PLANNING';
const PLANNING_TAB = 'Planning';
const DELIVERIES_TAB = 'Livraisons';
const PARTICIPANTS_TAB = 'Participants';
// Rôles possibles pour participer à un évènement (mêmes noms que dans evenements.html).
const ROLES = ['Cuisine', 'Bar', 'Merch', 'Accueil', 'SO', 'Intervention', 'Audiovisuel', 'Comm'];

const TZ = 'Europe/Paris';
const DAYS_AHEAD = 30;                                   // aujourd'hui + 30 jours = 31 jours ouverts
const SHIFTS = { '11': '14:00', '14': '17:00', '17': '20:00' };   // créneau → heure de fin
const SHIFT_START = { '11': '11:00', '14': '14:00', '17': '17:00' };
// Heure la plus tôt pour une livraison : le matin, dès 8h ; sinon le début du shift.
const DELIVERY_START = { '11': '08:00', '14': '14:00', '17': '17:00' };

// À lancer une fois depuis l'éditeur (▶ Exécuter) : ouvre la demande d'autorisation
// pour Drive, Google Sheets et Google Agenda. doGet seul ne touche à rien sans paramètres.
function autoriser() {
  DriveApp.getFolderById(FOLDER_ID).getName();
  Logger.log('Sheet du planning : ' + SpreadsheetApp.openById(PLANNING_SHEET_ID).getName());
  Logger.log('Agenda : ' + CalendarApp.getDefaultCalendar().getName());
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  try {
    if (p.doc) return readDoc(String(p.doc));
    if (p.action === 'planning') return json(planning());
    if (p.action === 'signup' || p.action === 'cancel') { change(p); return json(planning()); }
    if (p.action === 'delivery' || p.action === 'undelivery') { changeDelivery(p); return json(planning()); }
    if (p.action === 'events') return json({ events: listEvents() });
    if (p.action === 'join' || p.action === 'leave') { changeParticipation(p); return json({ events: listEvents() }); }
    return json({ error: 'demande inconnue' });
  } catch (err) {
    return json({ error: String(err.message || err) });
  }
}

// ---------- Docs des commissions ----------

function readDoc(id) {
  if (!/^[a-zA-Z0-9_-]{20,}$/.test(id)) return json({ error: 'identifiant de document invalide' });
  let file;
  try {
    file = DriveApp.getFileById(id);
  } catch (err) {
    return json({ error: 'document introuvable' });
  }
  if (!inFolder(file)) return json({ error: 'document hors du dossier de l\'app' });

  const res = UrlFetchApp.fetch(
    'https://www.googleapis.com/drive/v3/files/' + id + '/export?mimeType=text%2Fhtml',
    { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return json({ error: 'lecture impossible (' + res.getResponseCode() + ')' });

  return json({ html: res.getContentText(), updated: file.getLastUpdated().toISOString() });
}

function inFolder(file) {
  const parents = file.getParents();
  while (parents.hasNext()) if (parents.next().getId() === FOLDER_ID) return true;
  return false;
}

// ---------- Planning des permanences ----------
// Onglet « Planning » : une ligne par inscription. Colonnes : date | créneau | prénom | inscrit le.

function sheet() { return tab(PLANNING_TAB, ['date', 'créneau', 'prénom', 'inscrit le'], 'A:B'); }

// Ouvre un onglet du Sheet du planning, en le créant avec son en-tête s'il n'existe pas.
function tab(title, header, textCols) {
  const ss = SpreadsheetApp.openById(PLANNING_SHEET_ID);
  let sh = ss.getSheetByName(title);
  if (!sh) {
    sh = ss.insertSheet(title);
    sh.appendRow(header);
    sh.getRange(textCols).setNumberFormat('@');         // texte : le Sheet ne convertit pas les dates ni les heures
    sh.setFrozenRows(1);
  }
  return sh;
}

function planning() { return { signups: listSignups(), deliveries: listDeliveries() }; }

const today = () => Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
const lastDay = () => Utilities.formatDate(new Date(Date.now() + DAYS_AHEAD * 864e5), TZ, 'yyyy-MM-dd');
const asDate = v => (v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : String(v).trim());
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

// Toutes les lignes, avec leur numéro dans le Sheet (pour pouvoir les supprimer).
function rows() {
  const sh = sheet();
  const n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, 3).getValues().map((r, i) => ({
    row: i + 2, date: asDate(r[0]), shift: String(r[1]).trim(), name: String(r[2]).trim(),
  }));
}

function listSignups() {
  const from = today(), to = lastDay();
  return rows()
    .filter(r => r.date >= from && r.date <= to && r.name)
    .map(r => ({ date: r.date, shift: r.shift, name: r.name }));
}

// Date et créneau communs à toutes les actions du planning.
function checkSlot(date, shift) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < today() || date > lastDay()) throw new Error('date hors du planning');
  if (!SHIFTS[shift]) throw new Error('créneau inconnu');
}

function change(p) {
  const date = String(p.date || ''), shift = String(p.shift || ''), name = String(p.name || '').trim();
  checkSlot(date, shift);
  if (!name || name.length > 40) throw new Error('prénom manquant ou trop long');

  // Une écriture à la fois : deux inscriptions simultanées ne s'écrasent pas.
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const all = rows();
    if (p.action === 'signup') {
      const now = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
      if (date === today() && now.slice(11) >= SHIFTS[shift]) throw new Error('ce créneau est terminé');
      if (all.some(r => r.date === date && r.shift === shift && same(r.name, name))) throw new Error('tu es déjà inscrit·e sur ce shift');
      sheet().appendRow([date, shift, name, now]);
    } else {
      const mine = all.filter(r => r.date === date && r.shift === shift && same(r.name, name));
      mine.reverse().forEach(r => sheet().deleteRow(r.row));   // du bas vers le haut : les numéros restent justes
    }
  } finally {
    lock.releaseLock();
  }
}

// ---------- Livraisons ----------
// Onglet « Livraisons » : une ligne par livraison attendue pendant un créneau.
// Colonnes : date | créneau | heure | livraison | ajoutée par | ajoutée le.

function deliveriesSheet() {
  return tab(DELIVERIES_TAB, ['date', 'créneau', 'heure', 'livraison', 'ajoutée par', 'ajoutée le'], 'A:C');
}

const asTime = v => (v instanceof Date ? Utilities.formatDate(v, TZ, 'HH:mm') : String(v).trim());

function deliveryRows() {
  const sh = deliveriesSheet();
  const n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, 4).getValues().map((r, i) => ({
    row: i + 2, date: asDate(r[0]), shift: String(r[1]).trim(), time: asTime(r[2]), label: String(r[3]).trim(),
  }));
}

function listDeliveries() {
  const from = today(), to = lastDay();
  return deliveryRows()
    .filter(r => r.date >= from && r.date <= to && r.label)
    .map(r => ({ date: r.date, shift: r.shift, time: r.time, label: r.label }));
}

function changeDelivery(p) {
  const date = String(p.date || ''), shift = String(p.shift || '');
  const time = String(p.time || ''), label = String(p.label || '').trim(), name = String(p.name || '').trim();
  checkSlot(date, shift);
  if (!/^\d{2}:\d{2}$/.test(time) || time < DELIVERY_START[shift] || time > SHIFTS[shift]) throw new Error('heure hors du créneau');
  if (!label || label.length > 60) throw new Error('nom de la livraison manquant ou trop long');

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (p.action === 'delivery') {
      if (!name || name.length > 40) throw new Error('prénom manquant ou trop long');
      const now = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
      deliveriesSheet().appendRow([date, shift, time, label, name, now]);
    } else {
      const match = deliveryRows().filter(r => r.date === date && r.shift === shift && r.time === time && r.label === label);
      if (match.length) deliveriesSheet().deleteRow(match[match.length - 1].row);   // une seule ligne, même en double
    }
  } finally {
    lock.releaseLock();
  }
}

// ---------- Évènements ----------
// Agenda principal du compte qui exécute le script (celui de la coopérative), d'aujourd'hui aux 30 jours suivants.
// Renvoie le titre, les horaires, le lieu et la description (en texte brut) ; jamais les invités.

// Clé d'un évènement : identifiant Google + heure de début (les occurrences d'un évènement récurrent
// partagent le même identifiant).
const eventKey = e => e.getId() + '|' + e.getStartTime().toISOString();

function calendarEvents() {
  const from = new Date(); from.setHours(0, 0, 0, 0);
  const to = new Date(from.getTime() + (DAYS_AHEAD + 1) * 864e5);
  return CalendarApp.getDefaultCalendar().getEvents(from, to);
}

function listEvents() {
  const team = {}, roles = {};
  participantRows().forEach(r => {
    (team[r.key] = team[r.key] || []).push(r.name);
    (roles[r.key] = roles[r.key] || []).push({ name: r.name, role: r.role });
  });
  return calendarEvents().map(e => ({
    key: eventKey(e),
    title: e.getTitle(),
    start: e.getStartTime().toISOString(),
    end: e.getEndTime().toISOString(),
    allDay: e.isAllDayEvent(),
    location: e.getLocation() || '',
    description: plainText(e.getDescription()),
    team: team[eventKey(e)] || [],
    teamRoles: roles[eventKey(e)] || [],
  }));
}

// Description Google Agenda → texte brut (l'agenda la stocke en HTML) : retours à la ligne gardés,
// balises retirées, entités courantes décodées, 4000 caractères au plus. L'app l'affiche échappée.
function plainText(html) {
  if (!html) return '';
  return String(html)
    .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, (m, url, txt) => (txt.replace(/<[^>]+>/g, '') === url ? url : `${txt} (${url})`))
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 4000);
}

// ---------- Participants aux évènements ----------
// Onglet « Participants » : une ligne par personne et par évènement.
// Colonnes : clé | évènement | date | pseudo | inscrit le | rôle.

function participantsSheet() {
  const sh = tab(PARTICIPANTS_TAB, ['clé', 'évènement', 'date', 'pseudo', 'inscrit le', 'rôle'], 'A:C');
  if (!sh.getRange(1, 6).getValue()) sh.getRange(1, 6).setValue('rôle');   // onglet créé avant l'ajout des rôles
  return sh;
}

function participantRows() {
  const sh = participantsSheet();
  const n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, 6).getValues().map((r, i) => ({
    row: i + 2, key: String(r[0]).trim(), name: String(r[3]).trim(), role: String(r[5] || '').trim(),
  })).filter(r => r.key && r.name);
}

function changeParticipation(p) {
  const key = String(p.event || ''), name = String(p.name || '').trim();
  if (!name || name.length > 40) throw new Error('pseudo manquant ou trop long');
  const role = String(p.role || '').trim();
  if (p.action === 'join' && ROLES.indexOf(role) < 0) throw new Error('rôle inconnu');
  const event = calendarEvents().find(e => eventKey(e) === key);
  if (!event) throw new Error('évènement introuvable');

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const mine = participantRows().filter(r => r.key === key && same(r.name, name));
    if (p.action === 'join') {
      if (mine.length) {
        participantsSheet().getRange(mine[0].row, 6).setValue(role);   // déjà inscrit·e : change de rôle
      } else {
        const now = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
        const date = Utilities.formatDate(event.getStartTime(), TZ, 'yyyy-MM-dd');
        participantsSheet().appendRow([key, event.getTitle(), date, name, now, role]);
      }
    } else {
      mine.reverse().forEach(r => participantsSheet().deleteRow(r.row));
    }
  } finally {
    lock.releaseLock();
  }
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
