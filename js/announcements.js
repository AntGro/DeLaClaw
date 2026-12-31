// ===================================================================
// ANNOUNCEMENTS — the built-in DeLaClaw group
// ===================================================================
// A synthetic group that ships with the app: it is not a sharing
// group, has no Drive folder, no members and no items — it never
// enters the sharing adapter, the group poll, routing or the shared
// index. It exists so the mascot can post release announcements and
// tips to every user. The content is bundled data in this module: a
// new announcement ships with a release, and the app makes no network
// read for it.
//
// The only state is the reader's own: which announcement they have
// read up to, and which tips they have marked seen. It lives in one
// settings blob (`announcements_state`) in the user's personal data —
// the settings table syncs through their own Drive like every other
// personal table, so the state follows them across devices. Demo mode
// has no personal Drive, so it falls back to localStorage there.
// Nothing is ever sent to DeLaClaw: there is no server to send it to.
//
// This module is deliberately import-free, like shared-routing.js:
// the pure helpers are tested directly, and the loaders take the db
// (or storage) they read from. UI strings go through t() in the view;
// only the bundled content (announcement and tip texts) lives here,
// per language.

export const ANNOUNCE_GROUP_ID = '__announcements__';
export const ANNOUNCE_STATE_KEY = 'announcements_state';
export const ANNOUNCE_LS_KEY = 'claw_cc_announcements_state';

// The mascot, as a member-shaped identity so the conversation UI's
// avatar and byline render it exactly like a group member.
export const MASCOT_NAME = 'Clawderlos';
export const MASCOT_MEMBER = { member_id: 'clawderlos', display_name: MASCOT_NAME };

/** The mascot's avatar: the real Clawderlos artwork (icons/clawderlos.svg,
 *  the static avatar cut of the README artwork), never a letter-initial
 *  dot — everywhere the announcements group shows a face, it shows this.
 *  Same span shape as sharing-ui's avatarDot so the layouts line up. */
export function mascotAvatarHtml(size = 24) {
  return `<span class="sharing-avatar mascot-avatar" style="width:${size}px;height:${size}px" title="${MASCOT_NAME}"><img src="icons/clawderlos.svg" alt="" width="${size}" height="${size}"></span>`;
}

// ── Bundled announcements, oldest first ────────────────────────────
// Stable ids: the read cursor names one, and a renamed id would
// unread everything after it. sent_at is the release's date (UTC) —
// it drives the day separator and the bubble time like a message's.
export const ANNOUNCEMENTS = [
  {
    id: 'welcome-1',
    sent_at: '2026-12-28T09:00:00.000Z',
    text: {
      en: "Hi, I'm the DeLaClaw mascot. I'll use this space to sparingly share **news and tips**. Thanks for using the app — I hope you find it useful. If you'd like to support the project, giving it a star on [GitHub](https://github.com/AntGro/DeLaClaw) is a lovely way to do it.\n\nIf you're new here, [check the tips](#groups/tips) — they collect a few things the app can do that are easy to miss.\n\nPS: I can message you, but I **cannot see or access any of your data**. This app is built with **privacy as its core principle**.",
      fr: "Bonjour, je suis la mascotte de DeLaClaw. Je me servirai de cet espace pour partager, de temps en temps, des **nouvelles et des astuces**. Merci d'utiliser l'application — j'espère qu'elle vous sera utile. Si vous souhaitez soutenir le projet, lui donner une étoile sur [GitHub](https://github.com/AntGro/DeLaClaw) est une belle façon de le faire.\n\nSi vous découvrez l'application, [jetez un œil aux astuces](#groups/tips) : elles rassemblent quelques petites choses que l'application sait faire et qui passent facilement inaperçues.\n\nPS : je peux vous écrire, mais je ne peux **ni voir ni accéder à vos données**. Cette application est conçue avec **la vie privée comme principe central**.",
      es: "Hola, soy la mascota de DeLaClaw. Usaré este espacio para compartir, de vez en cuando, **novedades y consejos**. Gracias por usar la aplicación; espero que te resulte útil. Si quieres apoyar el proyecto, darle una estrella en [GitHub](https://github.com/AntGro/DeLaClaw) es una forma preciosa de hacerlo.\n\nSi eres nuevo por aquí, [echa un vistazo a los consejos](#groups/tips): reúnen algunas pequeñas cosas que la aplicación puede hacer y que es fácil pasar por alto.\n\nPD: puedo escribirte, pero **no puedo ver ni acceder a tus datos**. Esta aplicación está construida con **la privacidad como principio central**.",
    },
  },
  {
    id: 'group-games-1',
    sent_at: '2026-12-31T09:00:00.000Z',
    text: {
      en: "**Games have arrived.** In the DeLaClaw group you can now play [chess](#groups/games/chess), [backgammon](#groups/games/backgammon) and [tarot](#groups/games/tarot) **against Clawderlos** — and in a group with **two members**, play them **against each other**, one move at a time, whenever each of you likes.\n\n**Prefer not to see the games?** In Settings → General you can switch games off entirely, or hide just chess, backgammon or tarot. The games then disappear from the DeLaClaw group and from your groups — and your records stay untouched, in case you switch them back on.",
      fr: "**Les jeux sont arrivés.** Dans le groupe DeLaClaw, vous pouvez désormais jouer aux [échecs](#groups/games/chess), au [backgammon](#groups/games/backgammon) et au [tarot](#groups/games/tarot) **contre Clawderlos** — et dans un groupe de **deux membres**, y jouer **l'un contre l'autre**, coup après coup, quand chacun le souhaite.\n\n**Vous préférez ne pas voir les jeux ?** Dans Réglages → Général, vous pouvez désactiver les jeux entièrement, ou masquer seulement les échecs, le backgammon ou le tarot. Les jeux disparaissent alors du groupe DeLaClaw et de vos groupes — et vos résultats restent intacts, au cas où vous les réactiveriez.",
      es: "**Han llegado los juegos.** En el grupo DeLaClaw ya puedes jugar al [ajedrez](#groups/games/chess), el [backgammon](#groups/games/backgammon) y el [tarot](#groups/games/tarot) **contra Clawderlos** — y en un grupo de **dos miembros**, jugarlos **el uno contra el otro**, jugada a jugada, cuando cada uno quiera.\n\n**¿Prefieres no ver los juegos?** En Ajustes → General puedes desactivar los juegos por completo, u ocultar solo el ajedrez, el backgammon o el tarot. Los juegos desaparecen entonces del grupo DeLaClaw y de tus grupos, y tus resultados se conservan, por si vuelves a activarlos.",
    },
  },
];

// ── Bundled tips, in standing order ────────────────────────────────
// The pane shows unseen tips first, then the rest, each side keeping
// this order — never randomised, so a returning reader can tell at a
// glance whether the tip in front of them is new. `scene` names the
// SVG simulator the view draws for the tip.
export const TIPS = [
  {
    id: 'drag-buckets',
    scene: 'drag',
    title: {
      en: 'Reorder your buckets by dragging their chips',
      fr: 'Réordonnez vos compartiments en glissant leurs pastilles',
      es: 'Reordena tus compartimentos arrastrando sus chips',
    },
    text: {
      en: 'In the TODOs, Habits and Lists tabs, the bucket chips can be dragged sideways to reorder them. Press and hold a chip briefly, then slide it to its new place — the other chips make room as you go.',
      fr: 'Dans les onglets Tâches, Habitudes et Listes, les pastilles des compartiments se glissent latéralement pour les réordonner. Maintenez une pastille un instant, puis faites-la glisser à sa nouvelle place — les autres s\'écartent au passage.',
      es: 'En las pestañas de Tareas, Hábitos y Listas, los chips de los compartimentos se pueden arrastrar lateralmente para reordenarlos. Mantén pulsado un chip un momento y deslízalo a su nuevo lugar: los demás se apartan al pasar.',
    },
  },
  {
    id: 'markdown-link',
    scene: 'link',
    title: {
      en: 'Turn text into a link with [text](url)',
      fr: 'Transformez un texte en lien avec [texte](url)',
      es: 'Convierte un texto en enlace con [texto](url)',
    },
    text: {
      en: 'In any note or text field, write [the words](https://example.com) and the words become a tappable link to that address. It works in TODO and list notes, and here in group messages too.',
      fr: 'Dans n\'importe quelle note ou champ de texte, écrivez [les mots](https://exemple.com) et ces mots deviennent un lien cliquable vers cette adresse. Cela fonctionne dans les notes des tâches et des listes, et ici aussi dans les messages de groupe.',
      es: 'En cualquier nota o campo de texto, escribe [las palabras](https://ejemplo.com) y esas palabras se convertirán en un enlace a esa dirección. Funciona en las notas de tareas y listas, y también aquí, en los mensajes de grupo.',
    },
  },
  {
    id: 'drag-items',
    scene: 'itemdrag',
    title: {
      en: 'Drag an item into another bucket',
      fr: 'Glissez un élément dans un autre compartiment',
      es: 'Arrastra un elemento a otro compartimento',
    },
    text: {
      en: 'TODOs, habits and list items can move between buckets by dragging. Press and hold an item, slide it over the bucket it should live in, and let go — it lands in that bucket\'s list, and the counts follow.',
      fr: 'Les tâches, habitudes et éléments de liste peuvent passer d\'un compartiment à l\'autre par glisser-déposer. Maintenez un élément, faites-le glisser au-dessus du compartiment voulu et relâchez : il atterrit dans sa liste, et les compteurs suivent.',
      es: 'Las tareas, hábitos y elementos de lista pueden pasar de un compartimento a otro arrastrándolos. Mantén pulsado un elemento, deslízalo sobre el compartimento que quieras y suéltalo: aterrizará en su lista y los contadores le seguirán.',
    },
  },
  {
    id: 'add-birthday',
    scene: 'birthday',
    title: {
      en: 'Add a birthday from the Calendar',
      fr: 'Ajouter un anniversaire depuis le Calendrier',
      es: 'Añade un cumpleaños desde el Calendario',
    },
    text: {
      en: 'Birthdays live on the Calendar now — there is no separate tab for them. Use the + button at the top of the Calendar page and choose Birthday, then fill in the name and the date: the birthday lands on the calendar in pink, and comes back every year. If you open a day first, its own + menu fills the date in for you.',
      fr: 'Les anniversaires vivent désormais dans le Calendrier — il n\'y a plus d\'onglet séparé. Utilisez le bouton + en haut de la page Calendrier et choisissez Anniversaire, puis indiquez le nom et la date : l\'anniversaire apparaît en rose sur le calendrier, et revient chaque année. Si vous ouvrez d\'abord un jour, son propre menu + remplit la date pour vous.',
      es: 'Los cumpleaños viven ahora en el Calendario: ya no hay una pestaña separada para ellos. Usa el botón + en la parte superior de la página del Calendario y elige Cumpleaños, luego rellena el nombre y la fecha: el cumpleaños aparecerá en rosa en el calendario y volverá cada año. Si abres primero un día, su propio menú + rellena la fecha por ti.',
    },
  },
  {
    id: 'hide-and-biometrics',
    scene: 'privacy',
    title: {
      en: 'Hide items and buckets — and guard the reveal',
      fr: 'Masquer éléments et compartiments — et protéger la révélation',
      es: 'Oculta elementos y compartimentos — y protege al revelar',
    },
    text: {
      en: '**1. Hide** [icon:eye-off] — In TODOs, Habits and Lists — and for calendar events and birthdays — an item or a whole bucket can be hidden: set Privacy on screen to Hidden, from the item\'s actions or the ⋯ menu on a bucket\'s header. Its words become dots; dates, counts and colours stay, and a hidden bucket hides everything inside it.\n\n**2. Reveal** [icon:eye] — Tap the eye beside the dots and the words come back for a little while.\n\n**3. Guard the reveal** [icon:lock] — Turn on the biometric gate in Settings > General: this device verifies you once to enrol it, and one verification — Face ID, Touch ID, fingerprint or PIN — then opens reveals for 10 minutes. The gate lives on this device only: a lock, not encryption.',
      fr: '**1. Masquer** [icon:eye-off] — Dans Tâches, Habitudes et Listes — et pour les événements du calendrier et les anniversaires — un élément ou un compartiment entier peut être masqué : réglez Confidentialité à l\'écran sur Masqué, depuis les actions de l\'élément ou le menu ⋯ de l\'en-tête du compartiment. Ses mots deviennent des points ; les dates, les compteurs et les couleurs restent, et un compartiment masqué masque tout ce qu\'il contient.\n\n**2. Révéler** [icon:eye] — Touchez l\'œil à côté des points et les mots reviennent un petit moment.\n\n**3. Protéger la révélation** [icon:lock] — Activez le verrou biométrique dans Paramètres > Général : cet appareil vous vérifie une fois pour l\'enregistrer, puis une vérification — Face ID, Touch ID, empreinte digitale ou code — ouvre les révélations pour 10 minutes. Le verrou vit sur cet appareil seulement : un verrou, pas un chiffrement.',
      es: '**1. Ocultar** [icon:eye-off] — En Tareas, Hábitos y Listas — y en los eventos del calendario y los cumpleaños — un elemento o un compartimento entero puede ocultarse: pon su Privacidad en pantalla en Oculto, desde las acciones del elemento o el menú ⋯ de la cabecera del compartimento. Sus palabras se vuelven puntos; las fechas, los contadores y los colores se quedan, y un compartimento oculto oculta todo lo que contiene.\n\n**2. Revelar** [icon:eye] — Toca el ojo junto a los puntos y las palabras vuelven por un rato.\n\n**3. Proteger al revelar** [icon:lock] — Activa el bloqueo biométrico en Ajustes > General: este dispositivo te verifica una vez para registrarlo, y una verificación — Face ID, Touch ID, huella o PIN — abre las revelaciones durante 10 minutos. El bloqueo vive solo en este dispositivo: un bloqueo, no un cifrado.',
    },
  },
  {
    id: 'swipe-tabs',
    scene: 'swipe',
    title: {
      en: 'Swipe to switch tabs',
      fr: 'Glissez pour changer d\'onglet',
      es: 'Desliza para cambiar de pestaña',
    },
    text: {
      en: 'On your phone, swipe left or right anywhere on a tab to jump to the next one — no need to reach for the tab bar. The tabs follow your own order, and the swipe wraps around at both ends.\n\nA few surfaces keep the gesture for themselves: on the Calendar it turns the period instead, on a message it starts a reply — and this card steps through the tips with it.',
      fr: 'Sur votre téléphone, glissez vers la gauche ou la droite n\'importe où sur un onglet pour passer au suivant — sans avoir à viser la barre d\'onglets. Les onglets suivent votre propre ordre, et le glissement boucle aux deux extrémités.\n\nQuelques surfaces gardent le geste pour elles : sur le Calendrier, il tourne la période ; sur un message, il lance une réponse — et cette carte s\'en sert pour passer d\'une astuce à l\'autre.',
      es: 'En tu teléfono, desliza a la izquierda o a la derecha en cualquier parte de una pestaña para saltar a la siguiente, sin tener que alcanzar la barra de pestañas. Las pestañas siguen tu propio orden, y el gesto da la vuelta en ambos extremos.\n\nAlgunas superficies se quedan el gesto: en el Calendario pasa el periodo, en un mensaje inicia una respuesta, y esta tarjeta lo usa para pasar de un consejo a otro.',
    },
  },
  {
    id: 'add-event',
    scene: 'event',
    title: {
      en: 'Add an event from the Calendar',
      fr: 'Ajouter un événement depuis le Calendrier',
      es: 'Añade un evento desde el Calendario',
    },
    text: {
      en: 'Events live on the Calendar too. Use the + button at the top of the Calendar page and choose Event, then fill in the title and the start and end times — a new event opens timed, 9:00 to 10:00 that day, and the Timed / All day switch at the top of the form makes it span whole days instead. It lands on the grid as a chip showing its start time. If you open a day first, its own + menu fills the date in for you.',
      fr: 'Les événements vivent aussi dans le Calendrier. Utilisez le bouton + en haut de la page Calendrier et choisissez Événement, puis indiquez le titre et les heures de début et de fin — un nouvel événement s\'ouvre avec des horaires, de 9 h à 10 h ce jour-là, et le sélecteur Avec horaires / Journée entière, en haut du formulaire, le fait couvrir des journées entières. Il apparaît sur la grille en pastille avec son heure de début. Si vous ouvrez d\'abord un jour, son propre menu + remplit la date pour vous.',
      es: 'Los eventos también viven en el Calendario. Usa el botón + en la parte superior de la página del Calendario y elige Evento, luego rellena el título y las horas de inicio y fin: un evento nuevo se abre con hora, de 9:00 a 10:00 ese día, y el selector Con hora / Todo el día, en la parte superior del formulario, hace que abarque días completos. Aparece en la cuadrícula como una etiqueta con su hora de inicio. Si abres primero un día, su propio menú + rellena la fecha por ti.',
    },
  },
];

/** The inline structure a tip body may carry, applied to a block
 *  that has ALREADY been through esc(): **bold** spans and
 *  [icon:name] tokens naming a Lucide glyph. Parsing after escaping
 *  is the discipline — the markers are plain characters in the
 *  escaped text, and the only markup out is the <strong> built here
 *  and whatever the caller's resolver returns for an icon name, so
 *  content can never smuggle raw HTML through. An unmatched ** stays
 *  literal, and a token whose name the resolver doesn't know (it
 *  returns '') stays literal too: a typo'd glyph name shows as text
 *  in the card rather than vanishing. iconHtml(name) is the view's
 *  resolver (groups.js passes lucideIcon, which knows only the
 *  glyphs js/icons.js defines). A block without markers comes back
 *  unchanged. */
export function tipInlineHtml(escapedBlock, iconHtml) {
  const bolded = String(escapedBlock || '').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  return bolded.replace(/\[icon:([a-z0-9-]+)\]/g, (token, name) => iconHtml(name) || token);
}

/** One language of a bundled per-language field, English by fallback. */
export function localized(field, lang) {
  if (!field || typeof field !== 'object') return '';
  return field[lang] || field.en || '';
}

/** The announcements as conversation messages: one author, the
 *  mascot, so the view's run/day logic reads them unchanged. */
export function announceMessages(lang) {
  return ANNOUNCEMENTS.map(a => ({
    id: a.id,
    author_id: MASCOT_MEMBER.member_id,
    author_name: MASCOT_NAME,
    sent_at: a.sent_at,
    text: localized(a.text, lang),
  }));
}

// ── Reader state ───────────────────────────────────────────────────

/** Sanitise a stored blob: a cursor naming a known announcement (or
 *  null), and the seen-tip ids that still exist. Anything malformed
 *  reads as a fresh state rather than crashing the pane. */
export function parseAnnounceState(value) {
  let parsed = value;
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value); } catch { return { last_read_id: null, seen_tips: [] }; }
  }
  if (!parsed || typeof parsed !== 'object') return { last_read_id: null, seen_tips: [] };
  const lastReadId = ANNOUNCEMENTS.some(a => a.id === parsed.last_read_id) ? parsed.last_read_id : null;
  const seenTips = Array.isArray(parsed.seen_tips)
    ? [...new Set(parsed.seen_tips.filter(id => TIPS.some(tip => tip.id === id)))]
    : [];
  return { last_read_id: lastReadId, seen_tips: seenTips };
}

/** Announcements past the read cursor. A null or unknown cursor
 *  unreads the whole log, as a fresh group join does. */
export function unreadAnnounceCount(lastReadId) {
  const idx = ANNOUNCEMENTS.findIndex(a => a.id === lastReadId);
  return ANNOUNCEMENTS.length - (idx + 1);
}

/** Tips in display order: unseen first, seen after, the bundled
 *  order kept inside each side. */
export function orderedTips(seenIds) {
  const seen = seenIds instanceof Set ? seenIds : new Set(seenIds || []);
  return [...TIPS.filter(tip => !seen.has(tip.id)), ...TIPS.filter(tip => seen.has(tip.id))];
}

export function unseenTipCount(seenIds) {
  const seen = seenIds instanceof Set ? seenIds : new Set(seenIds || []);
  return TIPS.filter(tip => !seen.has(tip.id)).length;
}

/** One settings blob for the whole state, like the routing rules:
 *  settings merge newer-wins per key, so per-tip keys could resurrect
 *  an un-seen tip from a stale device; the blob travels whole.
 *
 *  Three outcomes, kept distinct: the stored state, a fresh state
 *  (the query succeeded and no row exists), and null — the read
 *  itself failed. The distinction is load-bearing: a failed read
 *  must never be mistaken for a fresh state, because the next save
 *  writes the whole blob and would erase the real one (the sharing
 *  engine's rule for group files: never write blind on a failed
 *  download). Callers cache only a successful load. */
export async function loadAnnounceState(db) {
  try {
    const { data, error } = await db.from('settings').select('value').eq('key', ANNOUNCE_STATE_KEY);
    if (error) throw error;
    return parseAnnounceState(data?.[0]?.value);
  } catch (e) {
    console.warn('loadAnnounceState:', e);
    return null;
  }
}

export async function saveAnnounceState(db, value) {
  const { error } = await db.from('settings').upsert(
    { key: ANNOUNCE_STATE_KEY, value: JSON.stringify(value), updated_at: new Date().toISOString() },
    { onConflict: 'key' });
  if (error) throw error;
}

/** Demo fallback: the demo adapter is reseeded on every boot, so the
 *  state would never survive a reload there; localStorage does.
 *  Deliberately no null outcome here, unlike loadAnnounceState:
 *  a local read has no transient failure mode — getItem throwing
 *  means storage is inaccessible, in which case the matching
 *  setItem fails too, and demo state is single-device with no
 *  synced blob anywhere for a blind write to clobber. A fresh
 *  state there loses nothing that exists anywhere else. */
export function loadAnnounceStateLocal(storage) {
  try { return parseAnnounceState(storage.getItem(ANNOUNCE_LS_KEY)); }
  catch { return { last_read_id: null, seen_tips: [] }; }
}

export function saveAnnounceStateLocal(storage, value) {
  try { storage.setItem(ANNOUNCE_LS_KEY, JSON.stringify(value)); }
  catch (e) { console.warn('saveAnnounceStateLocal:', e); }
}

/** The reader-state session the Groups view drives. The view
 *  supplies load/save (the Drive settings blob, or localStorage in
 *  demo); this owns the caching rule that keeps a failed read
 *  harmless: only a successful load is cached. A failure resolves
 *  null — state unavailable — the in-flight attempt is dropped so
 *  the next ensure() retries, and the writes below are no-ops
 *  while unavailable, so opening the pane or ticking a tip can
 *  never persist a fallback over the stored blob. The mirror rule
 *  holds on the way out: a failed save reverts the change it was
 *  persisting and the error propagates, so a caller can surface
 *  it — an unsaved change is never presented as landed. */
export function createAnnounceReader({ load, save }) {
  let current = null;   // the loaded state; null while unavailable
  let inflight = null;  // the shared in-flight load, if any
  async function ensure() {
    if (current) return current;
    if (!inflight) {
      inflight = (async () => {
        let loaded = null;
        try { loaded = await load(); } catch { loaded = null; }
        inflight = null;
        if (loaded) current = loaded;
        return current;
      })();
    }
    return inflight;
  }
  async function persist() { if (current) await save(current); }
  return {
    /** The loaded state, or null while no load has succeeded. */
    get: () => current,
    ensure,
    /** Opening the Announcements pane: advance the read cursor to
     *  the latest announcement and persist. False when nothing
     *  moved (unavailable, or already read). A failed save reverts
     *  the cursor and throws — the caller surfaces the error and
     *  the unread counts recompute from the reverted state. */
    async markRead() {
      const latest = ANNOUNCEMENTS[ANNOUNCEMENTS.length - 1];
      if (!current || !latest || current.last_read_id === latest.id) return false;
      const previous = current.last_read_id;
      current.last_read_id = latest.id;
      try { await persist(); }
      catch (e) { current.last_read_id = previous; throw e; }
      return true;
    },
    /** Tick or untick a tip's seen flag and persist; false while
     *  the state is unavailable. A failed save reverts the tick
     *  and throws, like markRead. */
    async setTipSeen(tipId, seen) {
      if (!current) return false;
      const previous = current.seen_tips;
      const next = new Set(previous);
      if (seen) next.add(tipId); else next.delete(tipId);
      current.seen_tips = [...next];
      try { await persist(); }
      catch (e) { current.seen_tips = previous; throw e; }
      return true;
    },
  };
}

// ── Tip scenes ─────────────────────────────────────────────────────
// Inline SVG simulators in the README gallery's visual language:
// the WHOLE app view in miniature — the header with its tab bar,
// the TODOs toolbar, the bucket nav chips and the bucket cards
// under them — so the action plays out on the real layout and its
// effect lands on the page itself (drag a bucket chip and the
// bucket cards below swap to match). Pure SMIL, the gallery
// technique: animateTransform/animate with spline pacing, no
// script, no JS engine. Colours are the app's own: CSS variables
// for the surfaces (both themes), the tab colours from state.js
// and the category palette for the data colours. Two frames per
// scene, a wide desktop frame and a narrow phone frame; the view
// renders both and CSS shows the one matching the width. Text
// inside a scene is the app's words, passed in as labels — the
// scene draws, it does not translate. Under prefers-reduced-motion
// the stylesheet hides the animated layer (.ts-anim) and shows the
// still (.ts-static) each scene also carries: the whole view,
// mid-action.

const TS_SPLINE = '0.42 0 0.58 1';
// CSS `ease` — the curve the app's own FLIP transitions run on
// (item-utils.js: displaced chips and bucket cards glide with
// `transform … ease`), and a linear spline for pointer-paced
// travel: a dragged element follows its pointer 1:1, no easing.
const TS_EASE = '0.25 0.1 0.25 1';
const TS_LINEAR = '0 0 1 1';
function _splineAnim(attr, values, keyTimes, dur, extra = '', spline = TS_SPLINE) {
  const splines = keyTimes.split(';').slice(1).map(() => spline).join('; ');
  return `<animate attributeName="${attr}" calcMode="spline" keySplines="${splines}" keyTimes="${keyTimes}" values="${values}" dur="${dur}" repeatCount="indefinite" ${extra}/>`;
}
function _moveAnim(values, keyTimes, dur, spline = TS_SPLINE) {
  const splines = keyTimes.split(';').slice(1).map(() => spline).join('; ');
  // additive="sum": the movers carry their slot in the base
  // transform and only the travel delta in the animation — without
  // it, SMIL replaces the base transform and the mover jumps to
  // the origin.
  return `<animateTransform attributeName="transform" type="translate" calcMode="spline" keySplines="${splines}" keyTimes="${keyTimes}" values="${values}" dur="${dur}" repeatCount="indefinite" additive="sum"/>`;
}
function _fadeAnim(values, keyTimes, dur) {
  return _splineAnim('opacity', values, keyTimes, dur);
}

// Lucide path data, copied from js/icons.js (the one source the
// gallery kit parses too), drawn with lucideIcon()'s stroke setup.
const TS_ICONS = {
  home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  'list-checks': '<path d="M13 5h8"/><path d="M13 12h8"/><path d="M13 19h8"/><path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/>',
  repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  calendar: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
  'calendar-plus': '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="M12 11v6"/><path d="M9 14h6"/>',
  'calendar-days': '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/><path d="M16 18h.01"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  'arrow-right': '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  funnel: '<path d="M10 20a1 1 0 0 0 .553.895l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .517-1.341L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.742 1.67l7.225 7.989A2 2 0 0 1 10 14z"/>',
  cake: '<path d="M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8"/><path d="M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1"/><path d="M2 21h20"/><path d="M7 8v3"/><path d="M12 8v3"/><path d="M17 8v3"/><path d="M7 4h.01"/><path d="M12 4h.01"/><path d="M17 4h.01"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  'chevron-left': '<path d="m15 18-6-6 6-6"/>',
  'chevron-right': '<path d="m9 18 6-6-6-6"/>',
  brain: '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/><path d="M17.599 6.5a3 3 0 0 0 .399-1.375"/><path d="M6.003 5.125A3 3 0 0 0 6.401 6.5"/><path d="M3.477 10.896a4 4 0 0 1 .585-.396"/><path d="M19.938 10.5a4 4 0 0 1 .585.396"/><path d="M6 18a4 4 0 0 1-1.967-.516"/><path d="M19.967 17.484A4 4 0 0 1 18 18"/>',
  list: '<path d="M3 12h18"/><path d="M3 18h18"/><path d="M3 6h18"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  moon: '<path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"/>',
  'folder-plus': '<path d="M12 10v6"/><path d="M9 13h6"/><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>',
  'circle-off': '<path d="m2 2 20 20"/><path d="M8.35 2.69A10 10 0 0 1 21.3 15.65"/><path d="M19.08 19.08A10 10 0 1 1 4.92 4.92"/>',
  flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/>',
  'more-vertical': '<circle cx="12" cy="12" r="1"/><circle cx="12" cy="5" r="1"/><circle cx="12" cy="19" r="1"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
  'eye-off': '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  'trash-2': '<path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  // Lucide's scan-face, for the platform's biometric prompt: the
  // app itself never draws that prompt (the OS presents it), so
  // icons.js has no glyph to copy — this is Lucide's own path data.
  'scan-face': '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><path d="M9 9h.01"/><path d="M15 9h.01"/>',
  // The header menu's and Settings' glyphs, for the privacy
  // scene's gate-enabling beat — copied from icons.js like the
  // rest: the gear on the menu's Settings row and the pane's
  // General nav, the lock on the gate's enable button, the × on
  // the sheet, and the sidebar's Data / Stats / Agents icons.
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  'log-out': '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  'hard-drive': '<line x1="22" x2="2" y1="12" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" x2="6.01" y1="16" y2="16"/><line x1="10" x2="10.01" y1="16" y2="16"/>',
  'bar-chart-3': '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
  bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
};
// Icons are defined once per scene (in the shell's <defs>) and
// instanced with <use>: the miniature repeats the same glyphs on
// every card, and the path data is the scene's biggest cost.
let _tsUid = '';
function _iconDefs(uid) {
  return `<defs>${Object.entries(TS_ICONS).map(([n, p]) => `<g id="${uid}i-${n}">${p}</g>`).join('')}</defs>`;
}
function _icon(name, x, y, size, color, opacity) {
  const op = opacity !== undefined ? ` opacity="${opacity}"` : '';
  // A var() colour can't ride the stroke attribute; route it
  // through color + currentColor instead (the tab colours).
  const paint = String(color).startsWith('var(')
    ? ` style="color:${color}" stroke="currentColor"`
    : ` stroke="${color}"`;
  return `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"${paint} stroke-width="2" stroke-linecap="round" stroke-linejoin="round"${op}><use href="#${_tsUid}i-${name}"/></svg>`;
}

// The header's storm logo: js/logo.js generateStorm with default
// parameters, embedded verbatim — the same inner markup the
// gallery kit stamps as STORM_LOGO_INNER (outer circle r=180,
// seven chords, stroke-width 10 on the 400 viewBox). The scene
// used to draw a reduced set of lines at stroke-width 24, which
// read as a scribble next to the real header's fine storm.
const TS_STORM_INNER = '<circle cx="200" cy="200" r="180.00" fill="none" stroke="currentColor" stroke-opacity="1" stroke-width="10"/><line x1="380.00" y1="200.00" x2="159.95" y2="24.51" stroke="currentColor" stroke-opacity="1" stroke-width="10"/><line x1="312.23" y1="59.27" x2="37.83" y2="121.90" stroke="currentColor" stroke-opacity="0.9999999999999998" stroke-width="10"/><line x1="159.95" y1="24.51" x2="37.83" y2="278.10" stroke="currentColor" stroke-opacity="1" stroke-width="10"/><line x1="37.83" y1="121.90" x2="159.95" y2="375.49" stroke="currentColor" stroke-opacity="1" stroke-width="10"/><line x1="37.83" y1="278.10" x2="312.23" y2="340.73" stroke="currentColor" stroke-opacity="0.9999999999999998" stroke-width="10"/><line x1="159.95" y1="375.49" x2="380.00" y2="200.00" stroke="currentColor" stroke-opacity="0.9999999999999998" stroke-width="10"/><line x1="312.23" y1="340.73" x2="312.23" y2="59.27" stroke="currentColor" stroke-opacity="0.9999999999999998" stroke-width="10"/>';
function _storm(x, y, size, color) {
  return `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 400 400" color="${color}">${TS_STORM_INNER}</svg>`;
}

// The tab bar, left to right: key, icon, uppercase label. The
// order is the header as the app is actually run — Memory and
// Lists before Calendar, a persisted tab_order (js/main.js
// getOrderedTabs); the ALL_TABS default in js/state.js puts
// Calendar fourth, and the gallery replicas follow that default,
// so the scene and the replicas differ here on purpose: the
// header on screen is the standard. Colours are not literals:
// each tab resolves through its --ts-tab-* variable in style.css,
// which carries the light set (ALL_TABS lightColor) in light
// theme and the dark set (color) in dark — the same split
// .view-tab makes with --tab-color / --tab-color-light. TODOS is
// the active tab of every scene (tinted cell, underline bar).
const TS_TABS = [
  ['welcome', 'home', 'Today'],
  ['todos', 'list-checks', 'TODOs'],
  ['habits', 'repeat', 'Habits'],
  ['flashcards', 'brain', 'Memory'],
  ['lists', 'list', 'Lists'],
  ['calendar', 'calendar', 'Calendar'],
  ['groups', 'users', 'Group'],
];
const TS_ACTIVE_TAB = 1;
const TS_CAL_TAB = 5; // the Calendar tab's slot in TS_TABS
function _tabVar(key) { return `var(--ts-tab-${key})`; }

/** The four buckets of the miniature page, in standing order, with
 *  the scene's counts composed the way the app composes its card
 *  stats ("N pending · M done"). Colours from the app palette.
 *  `prio` is the item's left-edge colour (its priority colour, or
 *  --fc-draft grey for a normal item); `flag` is the flag icon's
 *  colour — the priority colour when the item is flagged, null
 *  for a normal item (text colour at rest opacity), exactly as
 *  todoPriorityFlagBtn paints it. */
function _tsBuckets(l) {
  return [
    { color: '#22c55e', name: l.work, stats: `2 ${l.pendingWord} · 1 ${l.doneWord}`, item: l.itemWork, bar: 118, prio: '#f97316', flag: '#f97316', done: 1 },
    { color: '#ec4899', name: l.projects, stats: `3 ${l.pendingWord}`, item: l.itemProjects, bar: 88, prio: '#6b7280', flag: null },
    { color: '#14b8a6', name: l.home, stats: `1 ${l.pendingWord}`, item: l.itemHome, bar: 138, prio: '#6b7280', flag: null },
    { color: '#6c6f7e', name: l.personal, stats: `2 ${l.pendingWord}`, item: l.itemPersonal, bar: 104, prio: '#f97316', flag: '#f97316' },
  ];
}

// ── The miniature app view ─────────────────────────────────────────
// One window, two frames. The desktop frame is the app at window
// scale: logo and title, the labelled tab bar, the TODOs toolbar,
// centred nav chips, and the bucket cards in a two-column grid.
// The phone frame is the app at phone scale: status row, the fixed
// header with icon-only tabs, the compact toolbar, wrapping chips
// and full-width stacked cards. Both frames clip their content to
// the window's rounded corners, as a screen does. The phone frame
// is the README gallery's phone format, ported from
// scripts/svg-kit.js's phoneFrame below — the same corner profile,
// status bar and black bezel, at this frame's scale.

function _bandPath(x, y, w, h, r) {
  return `M ${x + r} ${y} H ${x + w - r} Q ${x + w} ${y} ${x + w} ${y + r} V ${y + h} H ${x} V ${y + r} Q ${x} ${y} ${x + r} ${y} Z`;
}

/** The desktop header's tab cells, laid out once: _desktopShell
 *  paints them, and a scene that animates the active tab (the
 *  swipe scene's tint and underline) reads the same geometry —
 *  one computation, so an overlay can never drift from the bar
 *  it rides on. The row flexes as the app's does (svg-kit
 *  paintChromeShell is the reference): each cell's basis is its
 *  content — icon, gap, uppercase label at 8px/600 with 1.1px
 *  letter-spacing — plus padding, and the free space is shared
 *  equally. Equal fixed cells were the scene's own invention;
 *  the real header gives CALENDAR a visibly wider cell than
 *  TODAY. Label width is estimated from its length (≈5px per
 *  glyph at 8px/600, plus spacing) so the long translations
 *  (FR "AUJOURD'HUI", "CALENDRIER") centre in their cell too;
 *  if the bases overflow the row, the cells squeeze
 *  proportionally instead. Each entry: { key, icon, labelText,
 *  cellX, cellW, gx } — gx is the icon/label group's left edge. */
function _desktopTabCells(l) {
  const tabX0 = 130, tabX1 = 624;
  const metas = TS_TABS.map(([key, icon, label], i) => {
    const labelText = (l.tabs[i] || label).toUpperCase();
    const groupW = 11 + 3 + labelText.length * 5 + (labelText.length - 1) * 1.1;
    return { key, icon, labelText, groupW, basis: groupW + 16 };
  });
  const basisSum = metas.reduce((s, m) => s + m.basis, 0);
  const share = basisSum < tabX1 - tabX0 ? (tabX1 - tabX0 - basisSum) / metas.length : 0;
  const squeeze = basisSum < tabX1 - tabX0 ? 1 : (tabX1 - tabX0) / basisSum;
  let cellX = tabX0;
  metas.forEach(m => {
    m.cellW = m.basis * squeeze + share;
    m.cellX = cellX;
    m.gx = cellX + (m.cellW - m.groupW) / 2;
    cellX += m.cellW;
  });
  return metas;
}

/** The desktop window + header + toolbar. Content (chips, cards)
 *  is the scene's own, painted by the caller inside the clip. The
 *  TODOs scenes take the defaults; a scene living on another page
 *  names its own active tab and draws its own toolbar instead. */
function _desktopShell(uid, l, activeIdx = TS_ACTIVE_TAB, toolbar = true) {
  let tabs = '';
  _desktopTabCells(l).forEach((m, i) => {
    const active = i === activeIdx;
    const v = _tabVar(m.key);
    tabs += `${active ? `<path d="${_bandPath(m.cellX, 10.5, m.cellW, 26.5, 7)}" style="fill:${v}" opacity="0.08"/>` : ''}`
      + _icon(m.icon, m.gx, 17.5, 11, v)
      + `<text x="${m.gx + 14}" y="26" font-size="8" font-weight="${active ? 700 : 600}" letter-spacing="1.1" style="fill:${v}">${m.labelText}</text>`
      + (active ? `<rect x="${m.cellX + m.cellW * 0.2}" y="37.4" width="${m.cellW * 0.6}" height="2.2" rx="1.1" style="fill:${v}"/>` : '');
  });
  return `<rect x="6" y="6" width="648" height="440" rx="14" fill="var(--bg)"/>
    <clipPath id="${uid}Win"><rect x="6" y="6" width="648" height="440" rx="14"/></clipPath>
    ${_iconDefs(uid)}
    <g clip-path="url(#${uid}Win)">
    <rect x="6" y="6" width="648" height="34" fill="var(--surface)"/>
    <rect x="6" y="39.5" width="648" height="1" fill="var(--border)"/>
    ${_storm(16, 13, 20, '#454dc6')}
    <text x="42" y="29.5" font-size="13.5" font-weight="700" letter-spacing="-0.3" fill="var(--text)">DeLaClaw</text>
    <rect x="122" y="15.25" width="1" height="15.5" fill="var(--border)"/>
    ${tabs}
    ${_icon('more-vertical', 632, 17, 12, '#71717a')}
    ${toolbar ? `<rect x="16" y="47" width="50" height="18" rx="9" fill="var(--accent)" opacity="0.12"/>
    <text x="24" y="59.5" font-size="9" font-weight="600" fill="var(--accent)">${l.pending}</text>
    ${_icon('moon', 74, 51, 10, '#6366f1')}
    <text x="88" y="59.5" font-size="9" fill="var(--text)" opacity="0.78">${l.snoozed}</text>
    <text x="140" y="59.5" font-size="9" fill="var(--muted)">${l.sort}</text>
    ${_icon('chevron-down', 196, 52, 8, 'var(--muted)')}
    ${_icon('folder-plus', 582, 50, 12, '#8b5cf6')}
    ${_icon('upload', 606, 50, 12, 'var(--text)')}
    ${_icon('search', 630, 50, 12, '#71717a')}` : ''}`;
}

// ── The phone frame, the README gallery's format ─────────────────
// scripts/svg-kit.js's phoneFrame is the source of truth: a
// 402-wide canvas, the iPhone continuous-corner profile (radius
// 60, Figma corner smoothing 0.6), a 54-tall status bar (the
// punch-hole camera, the 9:41 clock, signal bars, the wifi fan,
// the battery) and a black bezel 3 wide, inset by half its stroke.
// The scenes' phone frame is 292 wide, so every kit number scales
// by K = 292/402 ≈ 0.7264. The kit reserves its 54 above the app
// content; the scenes' old hand-drawn status row was only 26
// tall, so the shell shifts everything below the bar down by the
// difference — no scene re-lays out its own content for the bar.
// The frame's HEIGHT follows the gallery's viewport format: the
// kit's phone renders are 402×874 (calendar-iphone.svg), the
// real iPhone ratio, so a 292-wide frame stands 292×874/402 ≈
// 634.85 tall — and the scenes' content reflows to fill it
// (taller bucket cards, a roomier calendar grid), the way the
// real phone page uses the taller screen. The viewBox adds the
// uniform 4-unit margin the frame keeps on every side.
const _r2 = v => Math.round(v * 100) / 100;
const TS_PHONE_K = 292 / 402;
const TS_PHONE_BAR_H = _r2(54 * TS_PHONE_K);        // 39.22
const TS_PHONE_SHIFT = _r2(TS_PHONE_BAR_H - 26);    // 13.22
const TS_PHONE_H = _r2(292 * 874 / 402);            // 634.85
const TS_PHONE_VB_H = _r2(TS_PHONE_H + 8);          // 642.85

// Per-tip crop windows for the phone scenes: the SAME phone —
// frame, bezel, status bar and every coordinate inside are the
// full scene's — windowed to the zone each tip's action plays
// in, so the action renders larger in the tip card. A pure
// viewBox cut: the phone simply continues below the window.
// Each bottom sits a few units past the action zone's lowest
// edge (scene coordinates run 13.22 lower, the shell's shift),
// short of the next card's top, so nothing the animation
// touches is ever cut. Drag: the chip row + the three bucket
// cards the swap trades (Personal's card stays below the cut).
// Item-drag: the two cards the item travels between. Link: the
// Work card the typing and the rendered item live in. Birthday:
// the calendar toolbar, the grid's top rows and the add modal.
const TS_PHONE_VB_DRAG = '0 0 300 491';
const TS_PHONE_VB_MOVE = '0 0 300 375';
const TS_PHONE_VB_LINK = '0 0 300 281';
const TS_PHONE_VB_BDAY = '0 0 300 419';
// Event: the same toolbar and grid top as Birthday, but the
// add-event modal is the taller card (title, mode switch,
// start/end, timezone, summary, note) — the window runs to a
// few units past its foot, in the drag window's range.
const TS_PHONE_VB_EVENT = '0 0 300 486';
// Privacy: the Work and Projects cards whole — the hide plays on
// Work's header and first row, and the platform's prompt centres
// itself over the two cards' boundary.
const TS_PHONE_VB_PRIVACY = '0 0 300 379';
// Swipe: the toolbar zone, the chip rows and the first two
// cards of each view — the Habits view re-lays its taller
// toolbar into the same window, so the cut follows its second
// card's foot, a few units past it like the other crops.
const TS_PHONE_VB_SWIPE = '0 0 300 391';

/** The kit's phoneFramePath at an origin: the continuous-corner
 *  profile for a w×h box whose top-left is (x, y), radius 60 at
 *  kit scale with smoothing 0.6 — a straight port of
 *  scripts/svg-kit.js's phoneFramePath, same (a, b, c, d)
 *  derivation; only the M/L anchors carry the origin, the corner
 *  segments are relative. */
function _phoneFramePath(x, y, w, h) {
  const r = 60 * TS_PHONE_K, s = 0.6;
  const maxP = Math.min(w, h) / 2;
  const sm = (1 + s) * r > maxP ? Math.max(0, Math.min(s, maxP / r - 1)) : s;
  const rr = Math.min(r, maxP);
  const p = Math.min((1 + sm) * rr, maxP);
  const arcMeasure = 90 * (1 - sm);
  const L = Math.sin(arcMeasure / 2 * Math.PI / 180) * rr * Math.SQRT2;
  const alpha = (90 - arcMeasure) / 2;
  const p3p4 = rr * Math.tan(alpha / 2 * Math.PI / 180);
  const beta = 45 * sm * Math.PI / 180;
  const c = p3p4 * Math.cos(beta);
  const d = c * Math.tan(beta);
  const b = Math.max(0, (p - L - c - d) / 3);
  const a = 2 * b;
  const f = v => Math.round(v * 100) / 100;
  const tr = [
    `c ${f(a)} 0 ${f(a + b)} 0 ${f(a + b + c)} ${f(d)}`,
    `a ${f(rr)} ${f(rr)} 0 0 1 ${f(L)} ${f(L)}`,
    `c ${f(d)} ${f(c)} ${f(d)} ${f(b + c)} ${f(d)} ${f(a + b + c)}`,
  ].join(' ');
  const br = [
    `c 0 ${f(a)} 0 ${f(a + b)} ${f(-d)} ${f(a + b + c)}`,
    `a ${f(rr)} ${f(rr)} 0 0 1 ${f(-L)} ${f(L)}`,
    `c ${f(-c)} ${f(d)} ${f(-(b + c))} ${f(d)} ${f(-(a + b + c))} ${f(d)}`,
  ].join(' ');
  const bl = [
    `c ${f(-a)} 0 ${f(-(a + b))} 0 ${f(-(a + b + c))} ${f(-d)}`,
    `a ${f(rr)} ${f(rr)} 0 0 1 ${f(-L)} ${f(-L)}`,
    `c ${f(-d)} ${f(-c)} ${f(-d)} ${f(-(b + c))} ${f(-d)} ${f(-(a + b + c))}`,
  ].join(' ');
  const tl = [
    `c 0 ${f(-a)} 0 ${f(-(a + b))} ${f(d)} ${f(-(a + b + c))}`,
    `a ${f(rr)} ${f(rr)} 0 0 1 ${f(L)} ${f(-L)}`,
    `c ${f(c)} ${f(-d)} ${f(b + c)} ${f(-d)} ${f(a + b + c)} ${f(-d)}`,
  ].join(' ');
  return `M ${f(x + p)} ${f(y)} L ${f(x + w - p)} ${f(y)} ${tr} L ${f(x + w)} ${f(y + h - p)} ${br} L ${f(x + p)} ${f(y + h)} ${bl} L ${f(x)} ${f(y + p)} ${tl} Z`;
}

/** The kit's statusBarSvg at scene scale: the strip takes the
 *  header surface (the gallery's tab pages pass THEME.surface),
 *  the glyphs take the scene's text colour — the kit's T.text, so
 *  the ink follows the theme — while the camera body and the
 *  bezel stay black in both themes, as the kit hardcodes them. */
function _phoneStatusBar() {
  const k = TS_PHONE_K;
  const X = v => _r2(4 + v * k), Y = v => _r2(4 + v * k), S = v => _r2(v * k);
  const parts = [`<rect x="4" y="4" width="292" height="${TS_PHONE_BAR_H}" fill="var(--surface)"/>`];
  // The punch-hole camera: black body, dark lens.
  parts.push(`<circle cx="${X(34)}" cy="${Y(27)}" r="${S(9)}" fill="#000"/>`);
  parts.push(`<circle cx="${X(34)}" cy="${Y(27)}" r="${S(3.6)}" fill="#1c2733"/>`);
  // The 9:41 clock beside the camera, on the kit's baseline
  // (centred in the bar, 0.8 of the size above the baseline).
  parts.push(`<text x="${X(84)}" y="${Y((54 - 16.5) / 2 + 16.5 * 0.8)}" font-size="${S(16.5)}" font-weight="600" text-anchor="middle" fill="var(--text)">9:41</text>`);
  // Signal bars, bottom-aligned.
  [4.5, 6.5, 8.5, 10.5].forEach((bh, i) => {
    parts.push(`<rect x="${X(303 + i * 4.6)}" y="${Y(33 - bh)}" width="${S(3)}" height="${S(bh)}" rx="${S(1)}" fill="var(--text)"/>`);
  });
  // The wifi fan: three arcs and the dot.
  const wx = X(336), wy = Y(32.5);
  for (const r of [10.5, 7, 3.8]) {
    const rr = r * k, o = rr * Math.SQRT1_2;
    parts.push(`<path d="M ${_r2(wx - o)} ${_r2(wy - o)} A ${_r2(rr)} ${_r2(rr)} 0 0 1 ${_r2(wx + o)} ${_r2(wy - o)}" fill="none" stroke="var(--text)" stroke-width="${S(1.9)}" stroke-linecap="round"/>`);
  }
  parts.push(`<circle cx="${wx}" cy="${wy}" r="${S(1.8)}" fill="var(--text)"/>`);
  // The battery: outline and cap at 0.4, the fill solid.
  parts.push(`<rect x="${X(351)}" y="${Y(22)}" width="${S(25)}" height="${S(12)}" rx="${S(3.5)}" fill="none" stroke="var(--text)" opacity="0.4"/>`);
  parts.push(`<rect x="${X(352.5)}" y="${Y(23.5)}" width="${S(19)}" height="${S(9)}" rx="${S(2)}" fill="var(--text)"/>`);
  parts.push(`<rect x="${X(377.5)}" y="${Y(25)}" width="${S(1.8)}" height="${S(6)}" rx="${S(0.9)}" fill="var(--text)" opacity="0.4"/>`);
  return parts.join('');
}

/** The kit's bezel: the corner profile shrunk by its stroke
 *  (3 at kit scale) and inset by half of it, stroked black —
 *  each phone scene's closing element. */
function _phoneBezel() {
  const t = _r2(3 * TS_PHONE_K);
  return `<path d="${_phoneFramePath(4 + t / 2, 4 + t / 2, 292 - t, TS_PHONE_H - t)}" fill="none" stroke="#000" stroke-width="${t}"/>`;
}

/** The phone frame + status bar + header + toolbar. The header
 *  and everything the caller adds sit in a group shifted down by
 *  TS_PHONE_SHIFT, below the status bar; the caller closes that
 *  group and the clip group, then the bezel. */
function _phoneShell(uid, l, activeIdx = TS_ACTIVE_TAB, toolbar = true) {
  // Icon-only tabs, the gallery's phone geometry at this frame's
  // scale (45.4px stride, 43.4px cell, 18px icon, tint rounded at
  // the top only, 60% underline at the header's foot).
  let tabs = '';
  TS_TABS.forEach(([key, icon], i) => {
    const cellX = 36 + i * 34;
    const active = i === activeIdx;
    const v = _tabVar(key);
    tabs += `${active ? `<path d="${_bandPath(cellX + 0.75, 33, 32.5, 26.5, 6)}" style="fill:${v}" opacity="0.08"/>` : ''}`
      + _icon(icon, cellX + 10.25, 39.25, 13.5, v)
      + (active ? `<rect x="${cellX + 7.25}" y="60" width="19.5" height="2" rx="1" style="fill:${v}"/>` : '');
  });
  const framePath = _phoneFramePath(4, 4, 292, TS_PHONE_H);
  return `<path d="${framePath}" fill="var(--bg)"/>
    <clipPath id="${uid}Win"><path d="${framePath}"/></clipPath>
    ${_iconDefs(uid)}
    <g clip-path="url(#${uid}Win)">
    ${_phoneStatusBar()}
    <g transform="translate(0 ${TS_PHONE_SHIFT})">
    <rect x="4" y="30" width="292" height="32" fill="var(--surface)"/>
    <rect x="4" y="61.5" width="292" height="1" fill="var(--border)"/>
    ${_storm(9, 35.5, 21, '#454dc6')}
    ${tabs}
    ${_icon('more-vertical', 276, 40.5, 12, '#71717a')}
    ${toolbar ? `<rect x="12" y="69" width="47" height="18" rx="9" fill="var(--accent)" opacity="0.12"/>
    <text x="20" y="81.5" font-size="8.5" font-weight="600" fill="var(--accent)">${l.pending}</text>
    ${_icon('moon', 65, 73.5, 9, '#6366f1')}
    <text x="77" y="81.5" font-size="8.5" fill="var(--text)" opacity="0.78">${l.snoozed}</text>
    <text x="122" y="81.5" font-size="8.5" fill="var(--muted)">${l.sort}</text>
    ${_icon('chevron-down', 172, 74.5, 7, 'var(--muted)')}
    ${_icon('folder-plus', 236, 72, 11, '#8b5cf6')}
    ${_icon('upload', 254, 72, 11, 'var(--text)')}
    ${_icon('search', 272, 72, 11, '#71717a')}` : ''}`;
}

/** A bucket nav chip centred on the local origin: the app's chip
 *  is the bucket colour washed over the surface with the colour's
 *  own text — no dot, no border. */
function _navChipInner(w, color, label, font = 10.5) {
  return `<rect x="${-w / 2}" y="-11" width="${w}" height="22" rx="11" fill="${color}" opacity="0.12"/>
    <text x="0" y="3.8" font-size="${font}" font-weight="600" text-anchor="middle" fill="${color}">${label}</text>`;
}
function _navChipAt(cx, cy, w, color, label, font) {
  return `<g transform="translate(${cx} ${cy})">${_navChipInner(w, color, label, font)}</g>`;
}

/** The quick-add row of a bucket card: the input and its four
 *  buttons (priority, deadline, add, share), as the app paints
 *  them. Local origin at the card's top-left. */
function _addRowD(l) {
  const icons = [['circle-off', 'var(--muted)'], ['calendar', 'var(--muted)'], ['plus', '#8b5cf6'], ['share', '#6366f1']];
  return `<rect x="12" y="44" width="169" height="23" rx="5" fill="var(--bg)" stroke="var(--border)"/>
    <text x="20" y="59" font-size="9" fill="var(--muted)">${l.addTodo}</text>`
    + icons.map(([icon, col], i) => {
      const bx = 186 + i * 28;
      return `<rect x="${bx}" y="44" width="23" height="23" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_icon(icon, bx + 6, 50, 11, col)}`;
    }).join('');
}
function _addRowP(l) {
  const icons = [['circle-off', 'var(--muted)'], ['calendar', 'var(--muted)'], ['plus', '#8b5cf6'], ['share', '#6366f1']];
  return `<rect x="10" y="32" width="158" height="19" rx="4" fill="var(--bg)" stroke="var(--border)"/>
    <text x="17" y="45" font-size="8" fill="var(--muted)">${l.addTodo}</text>`
    + icons.map(([icon, col], i) => {
      const bx = 173 + i * 24;
      return `<rect x="${bx}" y="32" width="19" height="19" rx="4" fill="var(--surface)" stroke="var(--border)"/>${_icon(icon, bx + 4.75, 36.75, 9.5, col)}`;
    }).join('');
}

let _tsClipN = 0;
/** An item's left edge, painted as the app and the gallery
 *  generator paint it: the item's own 3px border-left — a 3px bar
 *  flush with the item's edge, running its full height, clipped
 *  to the item's rounded rect so its ends curve with the radius.
 *  (The scene's first cut drew a short inset pill, which read as
 *  a dash floating in the row.) */
function _edgeBar(x, y, w, h, r, color) {
  const id = `${_tsUid}ec${_tsClipN++}`;
  return `<clipPath id="${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/></clipPath><g clip-path="url(#${id})"><rect x="${x}" y="${y}" width="3" height="${h}" fill="${color}"/></g>`;
}

/** One desktop TODO row at the local origin (284 wide): the box,
 *  its left edge, then flag and text at the app's own offsets —
 *  content begins past the 3px border and the 12px padding, the
 *  flag icon sits in its button, the text after the row gap (the
 *  generator's contentX/textX geometry, at this card's scale).
 *  The flag carries the priority colour at full opacity when the
 *  item is flagged, the text colour at 0.45 when it is not. A
 *  'bar' row is set dressing: edge plus a text bar. */
function _itemRowGroupD(bucket, kind) {
  const h = kind === 'text' ? 28 : 22;
  const head = `<rect x="0" y="0" width="284" height="${h}" rx="6" fill="var(--surface)" stroke="var(--border)"/>${_edgeBar(0, 0, 284, h, 6, bucket.prio)}`;
  if (kind === 'text') {
    const flag = bucket.flag
      ? _icon('flag', 12.5, (h - 9.5) / 2, 9.5, bucket.flag)
      : _icon('flag', 12.5, (h - 9.5) / 2, 9.5, 'var(--text)', 0.45);
    return head + flag + `<text x="31" y="18" font-size="9.5" fill="var(--text)">${bucket.item}</text>`;
  }
  return head + `<rect x="31" y="8" width="${bucket.bar}" height="6" rx="3" fill="var(--border)"/>`;
}
function _itemRowD(bucket, y, kind) {
  return `<g transform="translate(10 ${y})">${_itemRowGroupD(bucket, kind)}</g>`;
}

/** The same row at phone scale (256 wide), local origin. */
function _itemRowGroupP(bucket) {
  const flag = bucket.flag
    ? _icon('flag', 14.5, 5.25, 10.5, bucket.flag)
    : _icon('flag', 14.5, 5.25, 10.5, 'var(--text)', 0.45);
  return `<rect x="0" y="0" width="256" height="21" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_edgeBar(0, 0, 256, 21, 5, bucket.prio)}`
    + flag + `<text x="36" y="13.5" font-size="9" fill="var(--text)">${bucket.item}</text>`;
}

/** A desktop bucket card (304×150) at the local origin: tinted
 *  body, solid colour header with name and stats, quick-add row,
 *  two item rows, and the collapsed Done toggle when the bucket
 *  has done items. `body` replaces the item rows (the link scene's
 *  Work card). */
function _bucketCardD(bucket, l, body, statsHtml) {
  return `<rect x="0" y="0" width="304" height="150" rx="10" fill="var(--surface)"/>
    <rect x="0" y="0" width="304" height="150" rx="10" fill="${bucket.color}" opacity="0.05"/>
    <path d="${_bandPath(0, 0, 304, 36, 10)}" fill="${bucket.color}"/>
    <text x="13" y="17" font-size="12.5" font-weight="600" fill="#fff">${bucket.name}</text>
    ${statsHtml !== undefined ? statsHtml : `<text x="13" y="30" font-size="8.5" fill="#fff" opacity="0.75">${bucket.stats}</text>`}
    ${_addRowD(l)}
    ${body !== undefined ? body : _itemRowD(bucket, 74, 'text') + _itemRowD(bucket, 107, 'bar')
      + (bucket.done ? `<rect x="10" y="134" width="284" height="1" fill="var(--border)"/><path d="M16 138 l0 8 l7 -4 z" fill="var(--muted)"/><text x="28" y="145.5" font-size="8.5" fill="var(--muted)">${l.doneLabel} (${bucket.done})</text>` : '')}
    <rect x="0" y="0" width="304" height="150" rx="10" fill="none" stroke="var(--border)"/>`;
}

/** A phone bucket card (272×84) at the local origin: the same
 *  anatomy compressed — header actions ride the band, as touch
 *  shows them. */
function _bucketCardP(bucket, l, body, statsHtml) {
  return `<rect x="0" y="0" width="272" height="84" rx="9" fill="var(--surface)"/>
    <rect x="0" y="0" width="272" height="84" rx="9" fill="${bucket.color}" opacity="0.05"/>
    <path d="${_bandPath(0, 0, 272, 27, 9)}" fill="${bucket.color}"/>
    <text x="11" y="12.5" font-size="10.5" font-weight="600" fill="#fff">${bucket.name}</text>
    ${statsHtml !== undefined ? statsHtml : `<text x="11" y="23" font-size="7.5" fill="#fff" opacity="0.75">${bucket.stats}</text>`}
    ${_icon('share', 216, 8.5, 10, '#fff', 0.65)}${_icon('pencil', 234, 8.5, 10, '#fff', 0.65)}${_icon('more-vertical', 252, 8.5, 10, '#fff', 0.65)}
    ${_addRowP(l)}
    ${body !== undefined ? body : `<g transform="translate(8 56)">${_itemRowGroupP(bucket)}</g>`}
    <rect x="0" y="0" width="272" height="84" rx="9" fill="none" stroke="var(--border)"/>`;
}

/** A phone bucket card at the taller height (272×104) the
 *  iPhone-ratio frame calls for: the standard card's head and
 *  quick-add, then two item rows — the text row and a dressing
 *  bar row — as the real page shows more than one item per
 *  bucket when the screen gives it room. */
function _bucketCardP2(bucket, l) {
  const body = `<g transform="translate(8 56)">${_itemRowGroupP(bucket)}</g><g transform="translate(8 80)">${_barRowGroupP(bucket)}</g>`;
  return _bucketCardP104(bucket, l, body);
}

// Drag timeline (6.3s loop), paced on the app's real chip drag
// (item-utils.js): rest · ring + press (the 150ms long-press,
// stretched so the press reads) · the chip lifts and travels at a
// steady pointer pace — linear, no easing, the way the real chip
// follows the pointer 1:1 — while its neighbour glides into the
// vacated slot on the real displaced-chip FLIP (250ms, CSS ease),
// starting as the dragged chip crosses its midpoint · the drop is
// a snap, as in the app (the chip lands in the placeholder's slot,
// no glide) · the bucket CARDS below swap on the real card FLIP
// (600ms, CSS ease) · hold the result · ring + press · drag back
// the same way · cards swap back · hold. The loop is symmetric,
// so it repeats with no seam. (The scene's lift and tilt are its
// own telegraphing — the real pickup is instant, shadow only.)
const DRAG_DUR = '6.3s';
const DRAG_KT_P = '0; 0.1746; 0.1984; 0.2778; 0.2857; 0.6032; 0.627; 0.7063; 0.7143; 1';
const DRAG_KT_H = '0; 0.2381; 0.2778; 0.6667; 0.7063; 1';
const DRAG_KT_C = '0; 0.2857; 0.3333; 0.381; 0.7143; 0.7619; 0.8095; 1';
// The dragged chip's own motion over DRAG_KT_P: the two travel
// segments run linear (pointer pace), the lifts and drops run on
// the app's ease; the tilt rides the same keyTimes on ease alone.
const DRAG_CHIP_SPLINES = [TS_EASE, TS_EASE, TS_LINEAR, TS_EASE, TS_EASE, TS_EASE, TS_LINEAR, TS_EASE, TS_EASE].join('; ');
function _dragChipMove(values) {
  return `<animateTransform attributeName="transform" type="translate" calcMode="spline" keySplines="${DRAG_CHIP_SPLINES}" keyTimes="${DRAG_KT_P}" values="${values}" dur="${DRAG_DUR}" repeatCount="indefinite" additive="sum"/>`;
}
function _dragChipRotate() {
  const splines = Array(9).fill(TS_EASE).join('; ');
  return `<animateTransform attributeName="transform" type="rotate" calcMode="spline" keySplines="${splines}" keyTimes="${DRAG_KT_P}" values="0; 0; -6; -6; 0; 0; -6; -6; 0; 0" dur="${DRAG_DUR}" repeatCount="indefinite" additive="sum"/>`;
}

function _dragScene(variant, l) {
  const [work, projects, home, personal] = _tsBuckets(l);
  _tsUid = variant === 'phone' ? 'dp' : 'dd';
  if (variant === 'phone') {
    // Phone: chips wrap two to a row's width — Work, Projects,
    // Home on the first row, Personal centred under. Projects arcs
    // right into Home's slot; below, the Projects and Home cards
    // trade places in the stack.
    const dx = 59;
    return `<svg class="groups-tip-scene-svg groups-tip-scene-phone" viewBox="${TS_PHONE_VB_DRAG}" role="img" aria-hidden="true">
      ${_phoneShell('dp', l)}
      ${_navChipAt(91, 106, 40, work.color, work.name, 9.5)}
      ${_navChipAt(150, 130, 62, personal.color, personal.name, 9.5)}
      <g transform="translate(14 146)">${_bucketCardP2(work, l)}</g>
      <g transform="translate(14 482)">${_bucketCardP2(personal, l)}</g>
      <g class="ts-anim">
      <rect x="116" y="95" width="64" height="22" rx="11" fill="none" stroke="var(--muted)" stroke-dasharray="4 3" opacity="0">${_fadeAnim('0; 0; 0.9; 0.9; 0; 0; 0.9; 0.9; 0; 0', '0; 0.1587; 0.1905; 0.2778; 0.3095; 0.5873; 0.619; 0.7063; 0.7381; 1', DRAG_DUR)}</rect>
      <rect x="185" y="95" width="44" height="22" rx="11" fill="none" stroke="var(--muted)" stroke-dasharray="4 3" opacity="0">${_fadeAnim('0; 0; 0.9; 0.9; 0; 0; 0.9; 0.9; 0; 0', '0; 0.1746; 0.2063; 0.2857; 0.3175; 0.6032; 0.6349; 0.7143; 0.746; 1', DRAG_DUR)}</rect>
      <line x1="232" y1="93" x2="232" y2="119" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round" opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', '0; 0.2302; 0.254; 0.2937; 0.3175; 1', DRAG_DUR)}</line>
      <g transform="translate(14 370)">${_moveAnim('0 0; 0 0; -8 -56; 0 -112; 0 -112; 8 -56; 0 0; 0 0', DRAG_KT_C, DRAG_DUR, TS_EASE)}${_bucketCardP2(home, l)}</g>
      <g transform="translate(14 258)">${_moveAnim('0 0; 0 0; 8 56; 0 112; 0 112; -8 56; 0 0; 0 0', DRAG_KT_C, DRAG_DUR, TS_EASE)}${_bucketCardP2(projects, l)}</g>
      <rect x="111" y="89" width="74" height="34" rx="17" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0.85; 0; 0.85; 0; 0', '0; 0.0714; 0.1032; 0.127; 0.1587; 1', DRAG_DUR)}</rect>
      <rect x="170" y="89" width="74" height="34" rx="17" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.85; 0; 0.85; 0; 0', '0; 0.5; 0.527; 0.5524; 0.5762; 0.6032; 1', DRAG_DUR)}</rect>
      <g transform="translate(207 106)">${_moveAnim('0 0; 0 0; -59 0; -59 0; 0 0; 0 0', DRAG_KT_H, DRAG_DUR, TS_EASE)}${_navChipInner(44, home.color, home.name, 9.5)}</g>
      <g transform="translate(148 106)">${_dragChipMove('0 0; 0 0; 0 -5; 59 -5; 59 0; 59 0; 59 -5; 0 -5; 0 0; 0 0')}${_dragChipRotate()}
        <ellipse cx="0" cy="16" rx="28" ry="3.5" fill="#000" opacity="0">${_fadeAnim('0; 0; 0.22; 0.22; 0; 0; 0.22; 0.22; 0; 0', DRAG_KT_P, DRAG_DUR)}</ellipse>
        ${_navChipInner(64, projects.color, projects.name, 9.5)}</g>
      </g>
      <g class="ts-static" display="none">
      <rect x="116" y="95" width="64" height="22" rx="11" fill="none" stroke="var(--muted)" stroke-dasharray="4 3"/>
      ${_navChipAt(207, 106, 44, home.color, home.name, 9.5)}
      <g transform="translate(178 100) rotate(-6)">${_navChipInner(64, projects.color, projects.name, 9.5)}</g>
      <line x1="232" y1="93" x2="232" y2="119" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round"/>
      <g transform="translate(14 258)">${_bucketCardP2(projects, l)}</g>
      <g transform="translate(14 370)">${_bucketCardP2(home, l)}</g>
      </g>
      </g>
      </g>
      ${_phoneBezel()}
    </svg>`;
  }
  // Desktop: one chip row (Work, Projects, Home, Personal) and the
  // cards in a two-by-two grid in the same order. Projects drags
  // right past Home; the Projects card (top-right) and the Home
  // card (bottom-left) then trade slots diagonally.
  const dx = 65;
  return `<svg class="groups-tip-scene-svg groups-tip-scene-desktop" viewBox="0 0 660 452" role="img" aria-hidden="true">
    ${_desktopShell('dd', l)}
    ${_navChipAt(228, 86, 44, work.color, work.name)}
    ${_navChipAt(420, 86, 68, personal.color, personal.name)}
    <g transform="translate(20 108)">${_bucketCardD(work, l)}</g>
    <g transform="translate(336 270)">${_bucketCardD(personal, l)}</g>
    <g class="ts-anim">
    <rect x="256" y="75" width="70" height="22" rx="11" fill="none" stroke="var(--muted)" stroke-dasharray="4 3" opacity="0">${_fadeAnim('0; 0; 0.9; 0.9; 0; 0; 0.9; 0.9; 0; 0', '0; 0.1587; 0.1905; 0.2778; 0.3095; 0.5873; 0.619; 0.7063; 0.7381; 1', DRAG_DUR)}</rect>
    <rect x="332" y="75" width="48" height="22" rx="11" fill="none" stroke="var(--muted)" stroke-dasharray="4 3" opacity="0">${_fadeAnim('0; 0; 0.9; 0.9; 0; 0; 0.9; 0.9; 0; 0', '0; 0.1746; 0.2063; 0.2857; 0.3175; 0.6032; 0.6349; 0.7143; 0.746; 1', DRAG_DUR)}</rect>
    <line x1="383" y1="72" x2="383" y2="100" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round" opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', '0; 0.2302; 0.254; 0.2937; 0.3175; 1', DRAG_DUR)}</line>
    <line x1="253" y1="72" x2="253" y2="100" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round" opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', '0; 0.6587; 0.6825; 0.7222; 0.746; 1', DRAG_DUR)}</line>
    <g transform="translate(20 270)">${_moveAnim('0 0; 0 0; 158 -59; 316 -162; 316 -162; 158 -103; 0 0; 0 0', DRAG_KT_C, DRAG_DUR, TS_EASE)}${_bucketCardD(home, l)}</g>
    <g transform="translate(336 108)">${_moveAnim('0 0; 0 0; -158 59; -316 162; -316 162; -158 103; 0 0; 0 0', DRAG_KT_C, DRAG_DUR, TS_EASE)}${_bucketCardD(projects, l)}</g>
    <rect x="251" y="69" width="80" height="34" rx="17" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0.85; 0; 0.85; 0; 0', '0; 0.0714; 0.1032; 0.127; 0.1587; 1', DRAG_DUR)}</rect>
    <rect x="316" y="69" width="80" height="34" rx="17" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.85; 0; 0.85; 0; 0', '0; 0.5; 0.527; 0.5524; 0.5762; 0.6032; 1', DRAG_DUR)}</rect>
    <g transform="translate(356 86)">${_moveAnim('0 0; 0 0; -65 0; -65 0; 0 0; 0 0', DRAG_KT_H, DRAG_DUR, TS_EASE)}${_navChipInner(48, home.color, home.name)}</g>
    <g transform="translate(291 86)">${_dragChipMove('0 0; 0 0; 0 -6; 65 -6; 65 0; 65 0; 65 -6; 0 -6; 0 0; 0 0')}${_dragChipRotate()}
      <ellipse cx="0" cy="17" rx="30" ry="3.5" fill="#000" opacity="0">${_fadeAnim('0; 0; 0.22; 0.22; 0; 0; 0.22; 0.22; 0; 0', DRAG_KT_P, DRAG_DUR)}</ellipse>
      ${_navChipInner(70, projects.color, projects.name)}</g>
    </g>
    <g class="ts-static" display="none">
    <rect x="256" y="75" width="70" height="22" rx="11" fill="none" stroke="var(--muted)" stroke-dasharray="4 3"/>
    ${_navChipAt(356, 86, 48, home.color, home.name)}
    <g transform="translate(323 80) rotate(-6)">${_navChipInner(70, projects.color, projects.name)}</g>
    <line x1="383" y1="72" x2="383" y2="100" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round"/>
    <g transform="translate(336 108)">${_bucketCardD(projects, l)}</g>
    <g transform="translate(20 270)">${_bucketCardD(home, l)}</g>
    </g>
    <text x="20" y="437" font-size="10" fill="var(--muted)">${l.hint}</text>
    </g>
    <rect x="6" y="6" width="648" height="440" rx="14" fill="none" stroke="var(--border)"/>
  </svg>`;
}

// Item-drag timeline (6.3s loop), paced on the app's real item
// drag (item-utils.js), the drag-buckets beats at item scale:
// rest · ring + press (the 150ms long-press, stretched so the
// press reads) · the item lifts and travels at a steady pointer
// pace — linear through its arc, the way the real item follows
// the pointer 1:1 — while the source's rows close up and the
// target's rows open on the real displaced-row FLIP (150ms, CSS
// ease), starting as the item crosses toward the target · the
// drop is a snap, as in the app: the item lands as the target's
// first row and both cards' counts change · hold · ring + press
// · drag back the same way · the item lands home, the counts
// change back · hold. The loop is symmetric, so it repeats with
// no seam. (The scene's lift and tilt are its own telegraphing —
// the real pickup is instant, shadow only.)
const MOVE_DUR = '6.3s';
const MOVE_KT_TRAVEL = '0; 0.1746; 0.1984; 0.2508; 0.2937; 0.3016; 0.6032; 0.627; 0.6698; 0.7222; 0.7302; 1';
const MOVE_KT_STATS = '0; 0.3016; 0.3492; 0.7302; 0.7778; 1';
// The moving item's own pacing over MOVE_KT_TRAVEL: the four
// travel segments (the arc's two legs, out and back) run linear
// at one constant speed — the legs' keyTimes are split in
// proportion to their lengths — the lifts and drops run on the
// app's ease.
const MOVE_SPLINES = [TS_EASE, TS_EASE, TS_LINEAR, TS_LINEAR, TS_EASE, TS_EASE, TS_EASE, TS_LINEAR, TS_LINEAR, TS_EASE, TS_EASE].join('; ');
function _itemMoveAnim(values) {
  return `<animateTransform attributeName="transform" type="translate" calcMode="spline" keySplines="${MOVE_SPLINES}" keyTimes="${MOVE_KT_TRAVEL}" values="${values}" dur="${MOVE_DUR}" repeatCount="indefinite" additive="sum"/>`;
}

/** Two card-stat lines cross-fading at the drop and back at the
 *  return: the counts are part of the consequence, so they change
 *  when the item lands, not when it leaves. */
function _statsSwap(x, y, font, a, b) {
  return `<text x="${x}" y="${y}" font-size="${font}" fill="#fff" opacity="0.75">${a}${_fadeAnim('0.75; 0.75; 0; 0; 0.75; 0.75', MOVE_KT_STATS, MOVE_DUR)}</text><text x="${x}" y="${y}" font-size="${font}" fill="#fff" opacity="0">${b}${_fadeAnim('0; 0; 0.75; 0.75; 0; 0', MOVE_KT_STATS, MOVE_DUR)}</text>`;
}

/** A phone dressing row (edge plus a text bar), local origin. */
function _barRowGroupP(bucket) {
  return `<rect x="0" y="0" width="256" height="21" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_edgeBar(0, 0, 256, 21, 5, bucket.prio)}<rect x="36" y="7.5" width="${bucket.bar}" height="6" rx="3" fill="var(--border)"/>`;
}

/** A phone bucket card at the taller height the item-drag scene
 *  needs (272×104): the standard card's head and quick-add, then
 *  the scene body — two item rows fit under the add row. */
function _bucketCardP104(bucket, l, body, statsHtml) {
  return `<rect x="0" y="0" width="272" height="104" rx="9" fill="var(--surface)"/>
    <rect x="0" y="0" width="272" height="104" rx="9" fill="${bucket.color}" opacity="0.05"/>
    <path d="${_bandPath(0, 0, 272, 27, 9)}" fill="${bucket.color}"/>
    <text x="11" y="12.5" font-size="10.5" font-weight="600" fill="#fff">${bucket.name}</text>
    ${statsHtml !== undefined ? statsHtml : `<text x="11" y="23" font-size="7.5" fill="#fff" opacity="0.75">${bucket.stats}</text>`}
    ${_icon('share', 216, 8.5, 10, '#fff', 0.65)}${_icon('pencil', 234, 8.5, 10, '#fff', 0.65)}${_icon('more-vertical', 252, 8.5, 10, '#fff', 0.65)}
    ${_addRowP(l)}
    ${body}
    <rect x="0" y="0" width="272" height="104" rx="9" fill="none" stroke="var(--border)"/>`;
}

function _itemDragScene(variant, l) {
  const [work, projects, home, personal] = _tsBuckets(l);
  _tsUid = variant === 'phone' ? 'mp' : 'md';
  const ringKt = '0; 0.0714; 0.1032; 0.127; 0.1587; 1';
  const ring2Kt = '0; 0.5; 0.527; 0.5524; 0.5762; 0.6032; 1';
  const shadowAnim = _fadeAnim('0; 0; 0.16; 0.16; 0; 0; 0.16; 0.16; 0; 0', '0; 0.1746; 0.1984; 0.2937; 0.3016; 0.6032; 0.627; 0.7222; 0.7302; 1', MOVE_DUR);
  const moverFade = _fadeAnim('1; 1; 0; 0; 1; 1', '0; 0.3016; 0.3254; 0.7302; 0.754; 1', MOVE_DUR);
  const rotateAnim = `<animateTransform attributeName="transform" type="rotate" calcMode="spline" keySplines="${Array(9).fill(TS_EASE).join('; ')}" keyTimes="0; 0.1746; 0.1984; 0.2937; 0.3016; 0.6032; 0.627; 0.7222; 0.7302; 1" values="0; 0; -2; -2; 0; 0; -2; -2; 0; 0" dur="${MOVE_DUR}" repeatCount="indefinite" additive="sum"/>`;
  if (variant === 'phone') {
    // Phone: the cards stack, so the item drags DOWN from Work
    // into Projects. Work's second row closes up over the vacated
    // slot; Projects' row makes room at the top.
    const workStats = _statsSwap(11, 23, 7.5, work.stats, `1 ${l.pendingWord} · 1 ${l.doneWord}`);
    const projStats = _statsSwap(11, 23, 7.5, projects.stats, `4 ${l.pendingWord}`);
    const slotAnim = _fadeAnim('0; 0; 0.85; 0.85; 0; 0; 0.85; 0.85; 0; 0', '0; 0.1984; 0.2302; 0.3016; 0.3333; 0.627; 0.6587; 0.7302; 0.7619; 1', MOVE_DUR);
    const workBody = `<rect x="8" y="56" width="256" height="21" rx="5" fill="none" stroke="var(--muted)" stroke-dasharray="4 3" opacity="0">${slotAnim}</rect>
      <line x1="10" y1="53" x2="262" y2="53" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round" opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', '0; 0.6841; 0.7079; 0.7381; 0.7619; 1', MOVE_DUR)}</line>
      <g>${_moveAnim('0 0; 0 0; 0 -24; 0 -24; 0 0; 0 0', '0; 0.2556; 0.2794; 0.6841; 0.7079; 1', MOVE_DUR, TS_EASE)}<g transform="translate(8 80)">${_barRowGroupP(work)}</g></g>`;
    const projBody = `<line x1="10" y1="53" x2="262" y2="53" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round" opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', '0; 0.2556; 0.2794; 0.3095; 0.3333; 1', MOVE_DUR)}</line>
      <g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', '0; 0.3016; 0.3254; 0.7302; 0.754; 1', MOVE_DUR)}<g transform="translate(8 56)">${_itemRowGroupP(work)}</g></g>
      <g>${_moveAnim('0 0; 0 0; 0 24; 0 24; 0 0; 0 0', '0; 0.2556; 0.2794; 0.6841; 0.7079; 1', MOVE_DUR, TS_EASE)}<g transform="translate(8 56)">${_barRowGroupP(projects)}</g></g>`;
    const workBodyStill = `<rect x="8" y="56" width="256" height="21" rx="5" fill="none" stroke="var(--muted)" stroke-dasharray="4 3"/><g transform="translate(8 80)">${_barRowGroupP(work)}</g>`;
    const projBodyStill = `<line x1="10" y1="53" x2="262" y2="53" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round"/><g transform="translate(8 56)">${_barRowGroupP(projects)}</g>`;
    return `<svg class="groups-tip-scene-svg groups-tip-scene-phone" viewBox="${TS_PHONE_VB_MOVE}" role="img" aria-hidden="true">
      ${_phoneShell('mp', l)}
      ${_navChipAt(91, 106, 40, work.color, work.name, 9.5)}
      ${_navChipAt(148, 106, 64, projects.color, projects.name, 9.5)}
      ${_navChipAt(207, 106, 44, home.color, home.name, 9.5)}
      ${_navChipAt(150, 130, 62, personal.color, personal.name, 9.5)}
      <g transform="translate(14 366)">${_bucketCardP2(home, l)}</g>
      <g transform="translate(14 478)">${_bucketCardP2(personal, l)}</g>
      <g class="ts-anim">
      <g transform="translate(14 142)">${_bucketCardP104(work, l, workBody, workStats)}</g>
      <g transform="translate(14 254)">${_bucketCardP104(projects, l, projBody, projStats)}</g>
      <rect x="17" y="193" width="266" height="31" rx="8" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0.85; 0; 0.85; 0; 0', ringKt, MOVE_DUR)}</rect>
      <rect x="17" y="305" width="266" height="31" rx="8" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.85; 0; 0.85; 0; 0', ring2Kt, MOVE_DUR)}</rect>
      <g transform="translate(22 198)">${_itemMoveAnim('0 0; 0 0; 0 -5; 10 56; 0 107; 0 112; 0 112; 0 107; 10 56; 0 -5; 0 0; 0 0')}${rotateAnim}${moverFade}
        <rect x="1" y="3" width="256" height="21" rx="5" fill="#000" opacity="0">${shadowAnim}</rect>
        ${_itemRowGroupP(work)}</g>
      </g>
      <g class="ts-static" display="none">
      <g transform="translate(14 142)">${_bucketCardP104(work, l, workBodyStill)}</g>
      <g transform="translate(14 254)">${_bucketCardP104(projects, l, projBodyStill)}</g>
      <g transform="translate(32 254) rotate(-2)"><rect x="1" y="3" width="256" height="21" rx="5" fill="#000" opacity="0.16"/>${_itemRowGroupP(work)}</g>
      </g>
      </g>
      </g>
      ${_phoneBezel()}
    </svg>`;
  }
  // Desktop: Work (top-left) and Projects (top-right) side by
  // side; the item crosses the gutter between the cards.
  const workStats = _statsSwap(13, 30, 8.5, work.stats, `1 ${l.pendingWord} · 1 ${l.doneWord}`);
  const projStats = _statsSwap(13, 30, 8.5, projects.stats, `4 ${l.pendingWord}`);
  const slotAnim = _fadeAnim('0; 0; 0.85; 0.85; 0; 0; 0.85; 0.85; 0; 0', '0; 0.1984; 0.2302; 0.3016; 0.3333; 0.627; 0.6587; 0.7302; 0.7619; 1', MOVE_DUR);
  const doneRow = `<rect x="10" y="134" width="284" height="1" fill="var(--border)"/><path d="M16 138 l0 8 l7 -4 z" fill="var(--muted)"/><text x="28" y="145.5" font-size="8.5" fill="var(--muted)">${l.doneLabel} (${work.done})</text>`;
  const workBody = `<rect x="10" y="74" width="284" height="28" rx="6" fill="none" stroke="var(--muted)" stroke-dasharray="4 3" opacity="0">${slotAnim}</rect>
    <line x1="12" y1="71" x2="292" y2="71" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round" opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', '0; 0.6841; 0.7079; 0.7381; 0.7619; 1', MOVE_DUR)}</line>
    <g>${_moveAnim('0 0; 0 0; 0 -31; 0 -31; 0 0; 0 0', '0; 0.2556; 0.2794; 0.6841; 0.7079; 1', MOVE_DUR, TS_EASE)}${_itemRowD(work, 107, 'bar')}${doneRow}</g>`;
  const projBody = `<line x1="12" y1="71" x2="292" y2="71" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round" opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', '0; 0.2556; 0.2794; 0.3095; 0.3333; 1', MOVE_DUR)}</line>
    <g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', '0; 0.3016; 0.3254; 0.7302; 0.754; 1', MOVE_DUR)}<g transform="translate(10 74)">${_itemRowGroupD(work, 'text')}</g></g>
    <g>${_moveAnim('0 0; 0 0; 0 31; 0 31; 0 0; 0 0', '0; 0.2556; 0.2794; 0.6841; 0.7079; 1', MOVE_DUR, TS_EASE)}${_itemRowD(projects, 74, 'bar')}</g>`;
  const workBodyStill = `<rect x="10" y="74" width="284" height="28" rx="6" fill="none" stroke="var(--muted)" stroke-dasharray="4 3"/>${_itemRowD(work, 107, 'bar')}${doneRow}`;
  const projBodyStill = `<line x1="12" y1="71" x2="292" y2="71" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round"/>${_itemRowD(projects, 74, 'bar')}`;
  return `<svg class="groups-tip-scene-svg groups-tip-scene-desktop" viewBox="0 0 660 452" role="img" aria-hidden="true">
    ${_desktopShell('md', l)}
    ${_navChipAt(228, 86, 44, work.color, work.name)}
    ${_navChipAt(291, 86, 70, projects.color, projects.name)}
    ${_navChipAt(356, 86, 48, home.color, home.name)}
    ${_navChipAt(420, 86, 68, personal.color, personal.name)}
    <g transform="translate(20 270)">${_bucketCardD(home, l)}</g>
    <g transform="translate(336 270)">${_bucketCardD(personal, l)}</g>
    <g class="ts-anim">
    <g transform="translate(20 108)">${_bucketCardD(work, l, workBody, workStats)}</g>
    <g transform="translate(336 108)">${_bucketCardD(projects, l, projBody, projStats)}</g>
    <rect x="25" y="177" width="294" height="38" rx="10" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0.85; 0; 0.85; 0; 0', ringKt, MOVE_DUR)}</rect>
    <rect x="341" y="177" width="294" height="38" rx="10" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.85; 0; 0.85; 0; 0', ring2Kt, MOVE_DUR)}</rect>
    <g transform="translate(30 182)">${_itemMoveAnim('0 0; 0 0; 0 -6; 158 -16; 316 -6; 316 0; 316 0; 316 -6; 158 -16; 0 -6; 0 0; 0 0')}${rotateAnim}${moverFade}
      <rect x="1" y="3" width="284" height="28" rx="6" fill="#000" opacity="0">${shadowAnim}</rect>
      ${_itemRowGroupD(work, 'text')}</g>
    </g>
    <g class="ts-static" display="none">
    <g transform="translate(20 108)">${_bucketCardD(work, l, workBodyStill)}</g>
    <g transform="translate(336 108)">${_bucketCardD(projects, l, projBodyStill)}</g>
    <g transform="translate(188 166) rotate(-2)"><rect x="1" y="3" width="284" height="28" rx="6" fill="#000" opacity="0.16"/>${_itemRowGroupD(work, 'text')}</g>
    </g>
    <text x="20" y="437" font-size="10" fill="var(--muted)">${l.hint}</text>
    </g>
    <rect x="6" y="6" width="648" height="440" rx="14" fill="none" stroke="var(--border)"/>
  </svg>`;
}

// Link timeline (9s loop): the item's full text, link pattern
// embedded, is typed into the Work bucket's own quick-add box —
// the box the card already paints, placeholder and all —
// character by character (the reveal steps by exactly one
// character, so letters land whole as typing reads; the cursor
// steps with the letters, one keystroke at a time, and blinks).
// The + button then rings as the line commits — Enter or + is
// how the real box adds — and the rendered item lands as the
// bucket's first row, with a callout ring on the link. A short
// fade at the seam hides the reset. (An earlier cut typed into
// a separate field invented below the quick-add row; there was
// never a reason for the text not to go in the box itself.)
const LINK_DUR = '9s';

/** The line typed in the link scene: the item's whole text with
 *  the [text](url) pattern around the linked word, so the typed
 *  line and the rendered item under it are the same sentence —
 *  the pattern is the only difference. Built from the same
 *  labels as the rendered sentence, in every language. */
function _linkTyped(l) {
  return `${l.visit} [DeLaClaw](delaclaw.com) ${l.today}`;
}

/** Cumulative advances of the typed line in DM Sans at the
 *  quick-add box's own text sizes (9px desktop, 8px phone),
 *  measured in Chromium (canvas measureText): the box's text
 *  is proportional, so each keystroke's step is that
 *  character's own advance, not a monospace grid. Keyed by
 *  font size, then the line itself; any other line falls back
 *  to a 0.44em average advance. */
const _LINK_CUM = {
  9: {
    'Visit [DeLaClaw](delaclaw.com) today': [6.5, 8.5, 12, 14.5, 17, 19.2, 22.2, 28.7, 32.7, 38.2, 42.2, 48.2, 50.7, 54.7, 61.2, 64.2, 67.2, 71.7, 75.7, 78.2, 82.2, 86.2, 88.7, 92.7, 99.2, 100.8, 104.8, 109.3, 116.3, 119.3, 121.6, 124.1, 128.6, 133.1, 137.1, 141.6],
    'Visiter [DeLaClaw](delaclaw.com) aujourd’hui': [6.5, 8.5, 12, 14.5, 17, 21, 24, 26.2, 29.2, 35.7, 39.7, 45.2, 49.2, 55.2, 57.7, 61.7, 68.2, 71.2, 74.2, 78.7, 82.7, 85.2, 89.2, 93.2, 95.7, 99.7, 106.2, 107.8, 111.8, 116.3, 123.3, 126.3, 128.6, 132.6, 137.1, 139.6, 144.1, 148.6, 151.6, 156.1, 159.1, 163.6, 168.1, 170.6],
    'Visita [DeLaClaw](delaclaw.com) hoy': [6.5, 8.5, 12, 14.5, 17, 21, 23.2, 26.2, 32.7, 36.7, 42.2, 46.2, 52.2, 54.7, 58.7, 65.2, 68.2, 71.2, 75.7, 79.7, 82.2, 86.2, 90.2, 92.7, 96.7, 103.2, 104.8, 108.8, 113.3, 120.3, 123.3, 125.6, 130.1, 134.6, 139.1],
  },
  8: {
    'Visit [DeLaClaw](delaclaw.com) today': [5.8, 7.5, 10.6, 12.9, 15.1, 17.1, 19.7, 25.5, 29.1, 34, 37.5, 42.8, 45.1, 48.6, 54.4, 57.1, 59.7, 63.7, 67.3, 69.5, 73.1, 76.6, 78.8, 82.4, 88.2, 89.6, 93.2, 97.2, 103.4, 106.1, 108.1, 110.3, 114.3, 118.3, 121.8, 125.8],
    'Visiter [DeLaClaw](delaclaw.com) aujourd’hui': [5.8, 7.5, 10.6, 12.9, 15.1, 18.6, 21.3, 23.3, 26, 31.7, 35.3, 40.2, 43.7, 49.1, 51.3, 54.8, 60.6, 63.3, 65.9, 69.9, 73.5, 75.7, 79.3, 82.8, 85, 88.6, 94.4, 95.8, 99.4, 103.4, 109.6, 112.3, 114.3, 117.8, 121.8, 124.1, 128.1, 132.1, 134.7, 138.7, 141.4, 145.4, 149.4, 151.6],
    'Visita [DeLaClaw](delaclaw.com) hoy': [5.8, 7.5, 10.6, 12.9, 15.1, 18.6, 20.6, 23.3, 29.1, 32.6, 37.5, 41.1, 46.4, 48.6, 52.2, 58, 60.6, 63.3, 67.3, 70.8, 73.1, 76.6, 80.2, 82.4, 85.9, 91.7, 93.2, 96.7, 100.7, 107, 109.6, 111.6, 115.6, 119.6, 123.6],
  },
};

function _linkCum(text, fontSize) {
  const table = _LINK_CUM[fontSize];
  if (table && table[text]) return table[text];
  const adv = fontSize * 0.44;
  return text.split('').map((_, i) => Math.round((i + 1) * adv * 10) / 10);
}

/** Widths for the typed line: the per-character cumulative
 *  advances, the total, and how far the line overflows the
 *  box's inner width (`visibleW`). An overflowing line fills
 *  the window first, then scrolls left under it as typing
 *  continues — what a real input does — so the tail being
 *  typed stays on screen. */
function _linkTypeMetrics(l, fontSize, visibleW) {
  const text = _linkTyped(l);
  const cum = _linkCum(text, fontSize);
  const totalW = cum[cum.length - 1];
  return { text, cum, totalW, overflow: Math.max(0, totalW - visibleW) };
}

/** The typing layer over the quick-add box, animated. The
 *  REVEAL steps by exactly one character at a time (discrete
 *  steps of that character's own advance, at the moment it
 *  is typed — letters appear whole, never sliced by a wipe),
 *  and the CURSOR steps with it, on the same keyTimes: it
 *  sits immediately after the last revealed character and
 *  jumps at each keystroke, the way a real caret behaves —
 *  it never glides between letters (an earlier cut ran it on
 *  a linear ramp; smooth travel is precisely what typing
 *  does not look like). Typing runs 0.06→0.46 of the loop.
 *  A line wider than the box fills the window character by
 *  character, then scrolls under it a character at a time —
 *  what a real input does — while the cursor, having stepped
 *  to the window's right edge, stays pinned there as the
 *  text steps beneath it. */
function _linkTypeAnim(uid, l, o) {
  const m = _linkTypeMetrics(l, o.fontSize, o.visibleW);
  const N = m.cum.length;
  const T0 = 0.06, T1 = 0.46;
  const f4 = v => Math.round(v * 10000) / 10000;
  const f2 = v => Math.round(v * 100) / 100;
  // One step per keystroke: (time, typed width) — the width
  // after k characters is the k-th cumulative advance.
  const steps = [[0, 0], [T0, 0]];
  for (let k = 1; k < N; k++) steps.push([T0 + (T1 - T0) * (k / N), m.cum[k - 1]]);
  steps.push([T1, m.totalW], [0.94, m.totalW], [0.97, 0], [1, 0]);
  const kt = steps.map(s => f4(s[0])).join('; ');
  const clipWin = steps.map(s => Math.min(s[1], o.visibleW)).join('; ');
  // The scroll (overflow only), on its own steps: it holds at
  // zero until the keystroke whose advance crosses the
  // window's right edge, then steps left by the excess at
  // that keystroke and each one after — the frontier stays
  // at the edge as the text steps beneath it.
  let scroll = '';
  if (m.overflow > 0) {
    const sSteps = [[0, 0], [T0, 0]];
    for (let k = 1; k <= N; k++) {
      if (m.cum[k - 1] > o.visibleW) sSteps.push([T0 + (T1 - T0) * (k / N), f2(-(m.cum[k - 1] - o.visibleW))]);
    }
    sSteps.push([0.94, -m.overflow], [0.97, 0], [1, 0]);
    scroll = `<animateTransform attributeName="transform" type="translate" calcMode="discrete" keyTimes="${sSteps.map(s => f4(s[0])).join('; ')}" values="${sSteps.map(s => `${s[1]} 0`).join('; ')}" dur="${LINK_DUR}" repeatCount="indefinite"/>`;
  }
  // The cursor rides the reveal's own steps, valued at the
  // frontier each step leaves: the box origin plus the typed
  // width, capped at the window's width — so once the window
  // fills, the value stops changing and the cursor stays
  // pinned at its right edge through the scroll segment.
  const curVals = steps.map(s => f2(o.x + Math.min(s[1], o.visibleW))).join('; ');
  return `<defs><clipPath id="${uid}Type"><rect x="${o.x}" y="${o.clipY}" width="0" height="${o.clipH}"><animate attributeName="width" calcMode="discrete" keyTimes="${kt}" values="${clipWin}" dur="${LINK_DUR}" repeatCount="indefinite"/></rect></clipPath></defs>
    <g clip-path="url(#${uid}Type)"><g>${scroll}<text x="${o.x}" y="${o.y}" font-size="${o.fontSize}" fill="var(--text)">${m.text}</text></g></g>
    <rect x="${o.x}" y="${o.cursorY}" width="${o.cursorW}" height="${o.cursorH}" fill="var(--accent)"><animate attributeName="x" calcMode="discrete" keyTimes="${kt}" values="${curVals}" dur="${LINK_DUR}" repeatCount="indefinite"/><animate attributeName="opacity" calcMode="discrete" keyTimes="0; 0.5" values="1; 0" dur="1.1s" repeatCount="indefinite"/></rect>`;
}

/** The still's typed line: the full line, scrolled to its end
 *  when it overflows, clipped at the box's inner width — the
 *  quick-add box as it rests once the line is typed. */
function _linkTypeStill(uid, l, o) {
  const m = _linkTypeMetrics(l, o.fontSize, o.visibleW);
  return `<defs><clipPath id="${uid}TypeStill"><rect x="${o.x}" y="${o.clipY}" width="${o.visibleW}" height="${o.clipH}"/></clipPath></defs>
    <g clip-path="url(#${uid}TypeStill)"><g transform="translate(${-m.overflow} 0)"><text x="${o.x}" y="${o.y}" font-size="${o.fontSize}" fill="var(--text)">${m.text}</text></g></g>`;
}

/** The Work card's body for the link scene. The card paints
 *  the quick-add row itself (box at 12,44, its placeholder at
 *  20,59); this body lays the typing over that very box — an
 *  interior cover hides the placeholder, a focus ring takes
 *  the box's border, the line types inside — then the +
 *  button's ring marks the commit and the rendered item lands
 *  as the bucket's first row (10,74). Local coordinates inside
 *  the desktop card (304 wide). */
function _linkBodyD(uid, l) {
  const sentence = `<tspan fill="var(--text)">${l.visit} </tspan><tspan fill="var(--accent)" text-decoration="underline">DeLaClaw</tspan><tspan fill="var(--muted)"> ${l.today}</tspan>`;
  const itemCore = `<rect x="0" y="0" width="284" height="28" rx="6" fill="var(--surface)" stroke="var(--border)"/>${_edgeBar(0, 0, 284, 28, 6, '#6b7280')}
      ${_icon('flag', 12.5, 9.25, 9.5, 'var(--text)', 0.45)}
      <text x="31" y="18" font-size="10">${sentence}</text>`;
  const cover = `<rect x="13" y="45" width="167" height="21" fill="var(--bg)"/>
      <rect x="12" y="44" width="169" height="23" rx="5" fill="none" stroke="var(--accent)" stroke-width="1.2"/>`;
  return `<g class="ts-anim">
    <g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', '0; 0.05; 0.06; 0.52; 0.58; 1', LINK_DUR)}
      ${cover}
      ${_linkTypeAnim(uid, l, { x: 20, y: 59, clipY: 47, clipH: 16, fontSize: 9, visibleW: 157, cursorY: 48.5, cursorW: 1.6, cursorH: 12.5 })}
    </g>
    <rect x="240" y="42" width="27" height="27" rx="7" fill="none" stroke="var(--accent)" stroke-width="1.6" opacity="0">${_fadeAnim('0; 0; 0.9; 0.9; 0; 0', '0; 0.47; 0.50; 0.54; 0.58; 1', LINK_DUR)}</rect>
    <g opacity="0">${_fadeAnim('0; 0; 1; 1', '0; 0.56; 0.64; 1', LINK_DUR)}${_moveAnim('0 5; 0 5; 0 0; 0 0', '0; 0.56; 0.64; 1', LINK_DUR)}
      <g transform="translate(10 74)">${itemCore}
      <path d="M268 6 h5 v5 M273 6 l-6 6" fill="none" stroke="var(--accent)" stroke-width="1.4" stroke-linecap="round"/>
      <rect x="50" y="4.5" width="58" height="19" rx="9.5" fill="none" stroke="var(--accent)" stroke-width="1.6" opacity="0">${_fadeAnim('0; 0; 0.9; 0; 0.9; 0; 0', '0; 0.66; 0.71; 0.77; 0.83; 0.88; 1', LINK_DUR)}</rect></g>
    </g>
    </g>
    <g class="ts-static" display="none">
      ${cover}
      ${_linkTypeStill(uid, l, { x: 20, y: 59, clipY: 47, clipH: 16, fontSize: 9, visibleW: 157 })}
      <g transform="translate(10 74)">${itemCore}</g>
    </g>`;
}

/** The same body inside the phone Work card (272 wide,
 *  taller): the card's quick-add box sits at 10,32 with its
 *  placeholder at 17,45, and the rendered item lands as the
 *  bucket's first row at (8,56). */
function _linkBodyP(uid, l) {
  const sentence = `<tspan fill="var(--text)">${l.visit} </tspan><tspan fill="var(--accent)" text-decoration="underline">DeLaClaw</tspan><tspan fill="var(--muted)"> ${l.today}</tspan>`;
  const itemCore = `<rect x="0" y="0" width="256" height="22" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_edgeBar(0, 0, 256, 22, 5, '#6b7280')}
      ${_icon('flag', 14.5, 5.75, 10.5, 'var(--text)', 0.45)}
      <text x="36" y="14.5" font-size="9">${sentence}</text>`;
  const cover = `<rect x="11" y="33" width="156" height="17" fill="var(--bg)"/>
      <rect x="10" y="32" width="158" height="19" rx="4" fill="none" stroke="var(--accent)" stroke-width="1.2"/>`;
  return `<g class="ts-anim">
    <g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', '0; 0.05; 0.06; 0.52; 0.58; 1', LINK_DUR)}
      ${cover}
      ${_linkTypeAnim(uid, l, { x: 17, y: 45, clipY: 34.5, clipH: 14, fontSize: 8, visibleW: 148, cursorY: 36.5, cursorW: 1.4, cursorH: 10.5 })}
    </g>
    <rect x="219" y="30" width="23" height="23" rx="6" fill="none" stroke="var(--accent)" stroke-width="1.6" opacity="0">${_fadeAnim('0; 0; 0.9; 0.9; 0; 0', '0; 0.47; 0.50; 0.54; 0.58; 1', LINK_DUR)}</rect>
    <g opacity="0">${_fadeAnim('0; 0; 1; 1', '0; 0.56; 0.64; 1', LINK_DUR)}${_moveAnim('0 5; 0 5; 0 0; 0 0', '0; 0.56; 0.64; 1', LINK_DUR)}
      <g transform="translate(8 56)">${itemCore}
      <rect x="60" y="3" width="58" height="16" rx="8" fill="none" stroke="var(--accent)" stroke-width="1.6" opacity="0">${_fadeAnim('0; 0; 0.9; 0; 0.9; 0; 0', '0; 0.66; 0.71; 0.77; 0.83; 0.88; 1', LINK_DUR)}</rect></g>
    </g>
    </g>
    <g class="ts-static" display="none">
      ${cover}
      ${_linkTypeStill(uid, l, { x: 17, y: 45, clipY: 34.5, clipH: 14, fontSize: 8, visibleW: 148 })}
      <g transform="translate(8 56)">${itemCore}</g>
    </g>`;
}

/** The phone Work card at the taller height the link scene needs
 *  (272×118): the standard card's head and quick-add, then the
 *  scene body. */
function _linkCardP(bucket, l, body) {
  return `<rect x="0" y="0" width="272" height="118" rx="9" fill="var(--surface)"/>
    <rect x="0" y="0" width="272" height="118" rx="9" fill="${bucket.color}" opacity="0.05"/>
    <path d="${_bandPath(0, 0, 272, 27, 9)}" fill="${bucket.color}"/>
    <text x="11" y="12.5" font-size="10.5" font-weight="700" fill="#fff">${bucket.name}</text>
    <text x="11" y="23" font-size="7.5" fill="#fff" opacity="0.8">${bucket.stats}</text>
    ${_icon('share', 216, 8.5, 10, '#fff', 0.65)}${_icon('pencil', 234, 8.5, 10, '#fff', 0.65)}${_icon('more-vertical', 252, 8.5, 10, '#fff', 0.65)}
    ${_addRowP(l)}
    ${body}
    <rect x="0" y="0" width="272" height="118" rx="9" fill="none" stroke="var(--border)"/>`;
}

function _linkScene(variant, l) {
  const [work, projects, home, personal] = _tsBuckets(l);
  _tsUid = variant === 'phone' ? 'lp' : 'ld';
  if (variant === 'phone') {
    return `<svg class="groups-tip-scene-svg groups-tip-scene-phone" viewBox="${TS_PHONE_VB_LINK}" role="img" aria-hidden="true">
      ${_phoneShell('lp', l)}
      ${_navChipAt(91, 106, 40, work.color, work.name, 9.5)}
      ${_navChipAt(148, 106, 64, projects.color, projects.name, 9.5)}
      ${_navChipAt(207, 106, 44, home.color, home.name, 9.5)}
      ${_navChipAt(150, 130, 62, personal.color, personal.name, 9.5)}
      <g transform="translate(14 146)">${_linkCardP(work, l, _linkBodyP('lp', l))}</g>
      <g transform="translate(14 272)">${_bucketCardP2(projects, l)}</g>
      <g transform="translate(14 384)">${_bucketCardP2(home, l)}</g>
      <g transform="translate(14 496)">${_bucketCardP2(personal, l)}</g>
      </g>
      </g>
      ${_phoneBezel()}
    </svg>`;
  }
  return `<svg class="groups-tip-scene-svg groups-tip-scene-desktop" viewBox="0 0 660 452" role="img" aria-hidden="true">
    ${_desktopShell('ld', l)}
    ${_navChipAt(228, 86, 44, work.color, work.name)}
    ${_navChipAt(291, 86, 70, projects.color, projects.name)}
    ${_navChipAt(356, 86, 48, home.color, home.name)}
    ${_navChipAt(420, 86, 68, personal.color, personal.name)}
    <g transform="translate(20 108)">${_bucketCardD(work, l, _linkBodyD('ld', l))}</g>
    <g transform="translate(336 108)">${_bucketCardD(projects, l)}</g>
    <g transform="translate(20 270)">${_bucketCardD(home, l)}</g>
    <g transform="translate(336 270)">${_bucketCardD(personal, l)}</g>
    </g>
    <rect x="6" y="6" width="648" height="440" rx="14" fill="none" stroke="var(--border)"/>
  </svg>`;
}

// Birthday timeline (12s loop): the month grid at rest · a ring
// on the Calendar toolbar's + button · the add menu drops with
// its Birthday row ringed · the add-birthday modal opens over the
// dimmed grid — the name types in, the date lands, Add is ringed ·
// the modal closes and the new birthday sits in its day cell as a
// pink chip, the cell ringed · hold · the chip fades at the seam,
// when everything else is already gone. The flow is the app's:
// the Calendar page's + menu is where birthdays are added since
// the Birthdays tab went away (opening a day first and using its
// own + menu is the same modal with the date pre-filled).
const BDAY_DUR = '12s';
const BDAY_KT_MENU = '0; 0.10; 0.14; 0.28; 0.32; 1';
const BDAY_KT_MODAL = '0; 0.31; 0.36; 0.68; 0.73; 1';
const BDAY_KT_CHIP = '0; 0.72; 0.79; 0.93; 0.97; 1';
// The name's typing steps: one keystroke per character between
// 0.38 and 0.54, the clip and the cursor stepping together —
// the widths valued at these times are the measured DM Sans
// advances of "Emma" (E, Em, Emm, Emma), per modal below.
const BDAY_KT_TYPE = '0; 0.38; 0.42; 0.46; 0.50; 0.54; 0.90; 0.94; 1';

/** One calendar chip: the type colour washed at 14% with its own
 *  3px left edge — the .cal-chip anatomy (calendar.js chipHTML,
 *  style.css .cal-chip). `body` is the chip's content at its own
 *  scale: a title text, or a text bar for dressing. */
function _calChip(w, h, color, body) {
  return `<rect x="0" y="0" width="${w}" height="${h}" rx="2" fill="${color}" opacity="0.14"/>${_edgeBar(0, 0, w, h, 2, color)}${body}`;
}

/** The Calendar toolbar, desktop: prev / Today / next, the month
 *  label as its two picker segments, the view and filter buttons,
 *  and on the right the + button (the add menu's anchor) and the
 *  search toggle — index.html's #calendarView toolbar. */
function _bdayToolbarD(l) {
  const mw = (l.monthName || 'March').length * 6.6;
  return `<rect x="16" y="47" width="22" height="20" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_icon('chevron-left', 21.5, 51.5, 11, 'var(--muted)')}
    <rect x="42" y="47" width="42" height="20" rx="5" fill="var(--surface)" stroke="var(--border)"/><text x="63" y="60" font-size="8.5" font-weight="600" text-anchor="middle" fill="var(--text)">${l.todayBtn}</text>
    <rect x="88" y="47" width="22" height="20" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_icon('chevron-right', 93.5, 51.5, 11, 'var(--muted)')}
    <text x="120" y="60.5" font-size="11" font-weight="600" fill="var(--text)">${l.monthName}</text>${_icon('chevron-down', 122 + mw, 53, 8, 'var(--muted)')}
    <text x="${132 + mw}" y="60.5" font-size="11" font-weight="600" fill="var(--text)">${l.yearLabel}</text>${_icon('chevron-down', 134 + mw + (l.yearLabel || '2027').length * 6.6, 53, 8, 'var(--muted)')}
    <rect x="262" y="47" width="22" height="20" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_icon('calendar-days', 267.5, 51.5, 11, 'var(--muted)')}
    <rect x="288" y="47" width="22" height="20" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_icon('funnel', 293.5, 51.5, 11, 'var(--muted)')}
    <rect x="594" y="47" width="24" height="20" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_icon('plus', 600, 51, 12, 'var(--text)')}
    <rect x="622" y="47" width="22" height="20" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_icon('search', 627.5, 51.5, 11, 'var(--muted)')}`;
}

/** The same toolbar at phone scale: one row, the month label as a
 *  single segment (the two picker chevrons would crowd the row
 *  out at this width). */
function _bdayToolbarP(l) {
  return `<rect x="10" y="69" width="19" height="19" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_icon('chevron-left', 14.5, 73.5, 10, 'var(--muted)')}
    <rect x="33" y="69" width="36" height="19" rx="5" fill="var(--surface)" stroke="var(--border)"/><text x="51" y="81.5" font-size="7.5" font-weight="600" text-anchor="middle" fill="var(--text)">${l.todayBtn}</text>
    <rect x="73" y="69" width="19" height="19" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_icon('chevron-right', 77.5, 73.5, 10, 'var(--muted)')}
    <text x="98" y="82" font-size="9.5" font-weight="600" fill="var(--text)">${l.monthLabel}</text>${_icon('chevron-down', 100 + (l.monthLabel || '').length * 5.6, 74, 7, 'var(--muted)')}
    <rect x="204" y="69" width="19" height="19" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_icon('calendar-days', 208.5, 73.5, 10, 'var(--muted)')}
    <rect x="227" y="69" width="19" height="19" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_icon('funnel', 231.5, 73.5, 10, 'var(--muted)')}
    <rect x="250" y="69" width="21" height="19" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_icon('plus', 255, 73, 11, 'var(--text)')}
    ${_icon('search', 277, 73.5, 10, 'var(--muted)')}`;
}

/** The month grid for March 2027 — the 1st is a Monday, so the
 *  weeks run clean — at desktop geometry (88×64 cells) and phone
 *  geometry (38×95 cells on a 99 pitch: the iPhone-ratio frame
 *  gives the grid room, and the cells take it, as the real
 *  Calendar's rows stretch to the screen). Three dressing chips
 *  (an event, a TODO bar, an existing birthday) and the target
 *  cell, the 14th, left empty for the animated chip. */
function _bdayCells(l, phone) {
  const cells = [];
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 7; c++) {
      const n = r * 7 + c + 1;
      const inMonth = n <= 31;
      const day = inMonth ? n : n - 31;
      const x = phone ? 10 + c * 40 : 16 + c * 90;
      const y = phone ? 110 + r * 99 : 90 + r * 66;
      const w = phone ? 38 : 88, h = phone ? 95 : 64;
      let inner = '';
      const chipW = phone ? 30 : 80, chipH = phone ? 11 : 13, chipY = y + (phone ? 16 : 19);
      const chipText = (t) => `<text x="8" y="${phone ? 8 : 9.5}" font-size="${phone ? 6.5 : 7.5}" fill="var(--text)">${t}</text>`;
      const chipBar = `<rect x="8" y="${phone ? 3 : 4}" width="${phone ? 14 : 38}" height="5" rx="2.5" fill="var(--border)"/>`;
      const chip = (color, body) => `<g transform="translate(${x + 4} ${chipY})">${_calChip(chipW, chipH, color, body)}</g>`;
      if (n === 3) inner = chip('var(--event-color)', phone ? chipBar : chipText(`${l.calTime} ${l.calEvent}`));
      if (n === 8) inner = chip('var(--accent)', chipBar);
      if (n === 22) inner = chip('var(--pink)', chipText(l.bdayExisting));
      cells.push(`<g${inMonth ? '' : ' opacity="0.38"'}><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${phone ? 5 : 6}" fill="var(--surface)" stroke="var(--border)"/><text x="${x + (phone ? 4 : 6)}" y="${y + (phone ? 12 : 14)}" font-size="${phone ? 8 : 8.5}" font-weight="600" fill="var(--muted)">${day}</text>${inner}</g>`);
    }
  }
  return cells.join('');
}

function _bdayDow(l, phone) {
  return l.dow.map((d, i) => `<text x="${phone ? 29 + i * 40 : 16 + i * 90 + 44}" y="${phone ? 104 : 84}" font-size="${phone ? 7 : 8}" font-weight="600" text-anchor="middle" fill="var(--muted)">${String(d).toUpperCase()}</text>`).join('');
}

/** The add-birthday modal (birthdays.js addBirthdayModalHTML):
 *  cake title, the identity row — avatar preview beside the name
 *  and date fields — the note, and Cancel / Add. `anim` carries
 *  the typing name and the landing date; the still is the same
 *  card filled. Desktop geometry; the phone card is _bdayModalP. */
function _bdayModalD(uid, l, anim) {
  const nameField = anim
    ? `<defs><clipPath id="${uid}BType"><rect x="258" y="171" width="0" height="15"><animate attributeName="width" calcMode="discrete" keyTimes="${BDAY_KT_TYPE}" values="0; 0; 6; 14; 22; 26; 26; 0; 0" dur="${BDAY_DUR}" repeatCount="indefinite"/></rect></clipPath></defs><g clip-path="url(#${uid}BType)"><text x="258" y="182" font-size="10" fill="var(--text)">${l.bdayName}</text></g><rect x="258" y="173" width="2" height="13" fill="var(--accent)"><animate attributeName="x" calcMode="discrete" keyTimes="${BDAY_KT_TYPE}" values="258; 258; 264; 272; 280; 284; 284; 258; 258" dur="${BDAY_DUR}" repeatCount="indefinite"/><animate attributeName="opacity" calcMode="discrete" keyTimes="0; 0.5" values="1; 0" dur="1.1s" repeatCount="indefinite"/></rect>`
    : `<text x="258" y="182" font-size="10" fill="var(--text)">${l.bdayName}</text>`;
  const dateText = anim
    ? `<text x="258" y="226" font-size="9.5" fill="var(--text)" opacity="0">${l.bdayDate}${_fadeAnim('0; 0; 1; 1; 0; 0', '0; 0.54; 0.58; 0.90; 0.94; 1', BDAY_DUR)}</text>`
    : `<text x="258" y="226" font-size="9.5" fill="var(--text)">${l.bdayDate}</text>`;
  return `<rect x="192" y="116" width="276" height="214" rx="12" fill="var(--surface)" stroke="var(--border)"/>
    ${_icon('cake', 208, 130, 15, 'var(--pink)')}<text x="229" y="142" font-size="12" font-weight="700" fill="var(--text)">${l.addBirthday}</text>
    <circle cx="226" cy="176" r="17" fill="var(--bg)" stroke="var(--border)"/>${_icon('user', 217.5, 167.5, 17, 'var(--muted)')}
    <text x="252" y="160" font-size="8" fill="var(--muted)">${l.nameLabel}</text>
    <rect x="252" y="166" width="200" height="24" rx="6" fill="var(--bg)" stroke="var(--border)"/>${nameField}
    <text x="252" y="204" font-size="8" fill="var(--muted)">${l.bdayLabel}</text>
    <rect x="252" y="210" width="200" height="24" rx="6" fill="var(--bg)" stroke="var(--border)"/>${dateText}
    <text x="208" y="254" font-size="8" fill="var(--muted)">${l.noteLabel}</text>
    <rect x="208" y="260" width="244" height="28" rx="6" fill="var(--bg)" stroke="var(--border)"/>
    <rect x="344" y="296" width="50" height="22" rx="6" fill="var(--surface)" stroke="var(--border)"/><text x="369" y="310.5" font-size="8.5" text-anchor="middle" fill="var(--text)">${l.cancelBtn}</text>
    <rect x="402" y="296" width="50" height="22" rx="6" fill="var(--accent)"/><text x="427" y="310.5" font-size="8.5" font-weight="600" text-anchor="middle" fill="#fff">${l.addBtn}</text>`;
}

/** The same modal at phone geometry (252 wide). */
function _bdayModalP(uid, l, anim) {
  const nameField = anim
    ? `<defs><clipPath id="${uid}BType"><rect x="81" y="224" width="0" height="14"><animate attributeName="width" calcMode="discrete" keyTimes="${BDAY_KT_TYPE}" values="0; 0; 5.5; 12.5; 19.5; 23.5; 23.5; 0; 0" dur="${BDAY_DUR}" repeatCount="indefinite"/></rect></clipPath></defs><g clip-path="url(#${uid}BType)"><text x="81" y="235" font-size="9" fill="var(--text)">${l.bdayName}</text></g><rect x="81" y="226" width="1.8" height="12" fill="var(--accent)"><animate attributeName="x" calcMode="discrete" keyTimes="${BDAY_KT_TYPE}" values="81; 81; 86.5; 93.5; 100.5; 104.5; 104.5; 81; 81" dur="${BDAY_DUR}" repeatCount="indefinite"/><animate attributeName="opacity" calcMode="discrete" keyTimes="0; 0.5" values="1; 0" dur="1.1s" repeatCount="indefinite"/></rect>`
    : `<text x="81" y="235" font-size="9" fill="var(--text)">${l.bdayName}</text>`;
  const dateText = anim
    ? `<text x="81" y="275" font-size="9" fill="var(--text)" opacity="0">${l.bdayDate}${_fadeAnim('0; 0; 1; 1; 0; 0', '0; 0.54; 0.58; 0.90; 0.94; 1', BDAY_DUR)}</text>`
    : `<text x="81" y="275" font-size="9" fill="var(--text)">${l.bdayDate}</text>`;
  return `<rect x="24" y="168" width="252" height="204" rx="12" fill="var(--surface)" stroke="var(--border)"/>
    ${_icon('cake', 38, 182, 13, 'var(--pink)')}<text x="56" y="193" font-size="11" font-weight="700" fill="var(--text)">${l.addBirthday}</text>
    <circle cx="52" cy="228" r="14" fill="var(--bg)" stroke="var(--border)"/>${_icon('user', 45, 221, 14, 'var(--muted)')}
    <text x="76" y="214" font-size="7.5" fill="var(--muted)">${l.nameLabel}</text>
    <rect x="76" y="220" width="184" height="22" rx="5" fill="var(--bg)" stroke="var(--border)"/>${nameField}
    <text x="76" y="254" font-size="7.5" fill="var(--muted)">${l.bdayLabel}</text>
    <rect x="76" y="260" width="184" height="22" rx="5" fill="var(--bg)" stroke="var(--border)"/>${dateText}
    <text x="38" y="298" font-size="7.5" fill="var(--muted)">${l.noteLabel}</text>
    <rect x="38" y="304" width="224" height="24" rx="5" fill="var(--bg)" stroke="var(--border)"/>
    <rect x="166" y="336" width="46" height="20" rx="5" fill="var(--surface)" stroke="var(--border)"/><text x="189" y="349.5" font-size="8" text-anchor="middle" fill="var(--text)">${l.cancelBtn}</text>
    <rect x="218" y="336" width="46" height="20" rx="5" fill="var(--accent)"/><text x="241" y="349.5" font-size="8" font-weight="600" text-anchor="middle" fill="#fff">${l.addBtn}</text>`;
}

function _birthdayScene(variant, l) {
  const phone = variant === 'phone';
  _tsUid = phone ? 'bp' : 'bd';
  const uid = _tsUid;
  // The add menu, its Birthday row tinted and (in the animated
  // layer) ringed; geometry per frame.
  const menu = phone
    ? `<rect x="158" y="92" width="132" height="50" rx="8" fill="var(--surface)" stroke="var(--border)"/>
      <rect x="162" y="96" width="124" height="21" rx="5" fill="var(--pink)" opacity="0.10"/>
      ${_icon('cake', 167, 101, 11, 'var(--pink)')}<text x="182" y="110.5" font-size="8" fill="var(--text)">${l.addBirthday}</text>
      ${_icon('calendar-plus', 167, 123.5, 11, 'var(--muted)')}<text x="182" y="133" font-size="8" fill="var(--text)">${l.addEvent}</text>`
    : `<rect x="486" y="71" width="158" height="54" rx="8" fill="var(--surface)" stroke="var(--border)"/>
      <rect x="490" y="75" width="150" height="23" rx="5" fill="var(--pink)" opacity="0.10"/>
      ${_icon('cake', 496, 80.5, 12, 'var(--pink)')}<text x="512" y="90" font-size="8.5" fill="var(--text)">${l.addBirthday}</text>
      ${_icon('calendar-plus', 496, 104.5, 12, 'var(--muted)')}<text x="512" y="114" font-size="8.5" fill="var(--text)">${l.addEvent}</text>`;
  const ringPlus = phone
    ? `<rect x="248" y="67" width="25" height="23" rx="6" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0.85; 0; 0.85; 0; 0', '0; 0.025; 0.05; 0.075; 0.10; 1', BDAY_DUR)}</rect>`
    : `<rect x="592" y="45" width="28" height="24" rx="7" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0.85; 0; 0.85; 0; 0', '0; 0.025; 0.05; 0.075; 0.10; 1', BDAY_DUR)}</rect>`;
  const ringRow = phone
    ? `<rect x="160" y="94" width="128" height="25" rx="6" fill="none" stroke="var(--pink)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.9; 0; 0.9; 0; 0', '0; 0.17; 0.195; 0.22; 0.245; 0.27; 1', BDAY_DUR)}</rect>`
    : `<rect x="488" y="73" width="154" height="27" rx="7" fill="none" stroke="var(--pink)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.9; 0; 0.9; 0; 0', '0; 0.17; 0.195; 0.22; 0.245; 0.27; 1', BDAY_DUR)}</rect>`;
  const ringAdd = phone
    ? `<rect x="216" y="334" width="50" height="24" rx="7" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.9; 0; 0.9; 0; 0', '0; 0.60; 0.625; 0.65; 0.675; 0.70; 1', BDAY_DUR)}</rect>`
    : `<rect x="400" y="294" width="54" height="26" rx="8" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.9; 0; 0.9; 0; 0', '0; 0.60; 0.625; 0.65; 0.675; 0.70; 1', BDAY_DUR)}</rect>`;
  // The phone dim lives in the shell's shifted group, so it
  // starts a shift above the frame top and runs the frame's full
  // height — the whole screen dims, status bar included.
  const dimRect = phone
    ? `<rect x="4" y="${_r2(4 - TS_PHONE_SHIFT)}" width="292" height="${TS_PHONE_H}" fill="#000" opacity="0">${_fadeAnim('0; 0; 0.22; 0.22; 0; 0', BDAY_KT_MODAL, BDAY_DUR)}</rect>`
    : `<rect x="6" y="6" width="648" height="440" fill="#000" opacity="0">${_fadeAnim('0; 0; 0.22; 0.22; 0; 0', BDAY_KT_MODAL, BDAY_DUR)}</rect>`;
  const dimStill = phone
    ? `<rect x="4" y="${_r2(4 - TS_PHONE_SHIFT)}" width="292" height="${TS_PHONE_H}" fill="#000" opacity="0.22"/>`
    : `<rect x="6" y="6" width="648" height="440" fill="#000" opacity="0.22"/>`;
  // The payoff: the new birthday as a pink chip in the 14th's cell
  // (desktop row 2, phone row 2 — both the Sunday column), and a
  // ring around the cell while it settles.
  const chipText = (t) => `<text x="8" y="${phone ? 8 : 9.5}" font-size="${phone ? 6.5 : 7.5}" fill="var(--text)">${t}</text>`;
  // The landed chip annotates the name with the turning age, as
  // the app's birthday chips do (.cal-chip-age: quieter paint,
  // spent first by the clamp). The desktop chip has the room;
  // the phone chip is 30 wide — the name alone nearly fills it,
  // which is the app's own narrow-cell outcome, so it stays bare.
  const chipTextAge = (name, turns) => `<text x="8" y="9.5" font-size="7.5" fill="var(--text)">${name} <tspan font-size="6.8" opacity="0.72">${turns}</tspan></text>`;
  const newChip = phone
    ? `<g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', BDAY_KT_CHIP, BDAY_DUR)}${_moveAnim('0 3; 0 3; 0 0; 0 0; 0 3; 0 3', BDAY_KT_CHIP, BDAY_DUR)}<g transform="translate(254 225)">${_calChip(30, 11, 'var(--pink)', chipText(l.bdayName))}</g></g>`
    : `<g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', BDAY_KT_CHIP, BDAY_DUR)}${_moveAnim('0 3; 0 3; 0 0; 0 0; 0 3; 0 3', BDAY_KT_CHIP, BDAY_DUR)}<g transform="translate(560 175)">${_calChip(80, 13, 'var(--pink)', chipTextAge(l.bdayName, l.bdayTurns))}</g></g>`;
  const cellRing = phone
    ? `<rect x="248" y="207" width="42" height="99" rx="7" fill="none" stroke="var(--pink)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.9; 0; 0.9; 0; 0', '0; 0.78; 0.805; 0.83; 0.855; 0.88; 1', BDAY_DUR)}</rect>`
    : `<rect x="554" y="154" width="92" height="68" rx="8" fill="none" stroke="var(--pink)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.9; 0; 0.9; 0; 0', '0; 0.78; 0.805; 0.83; 0.855; 0.88; 1', BDAY_DUR)}</rect>`;
  const modal = phone ? _bdayModalP(uid, l, true) : _bdayModalD(uid, l, true);
  const modalStill = phone ? _bdayModalP(uid, l, false) : _bdayModalD(uid, l, false);
  // The phone frame's taller screen lets the modal sit nearer
  // the vertical centre, as the real sheet does; the ring on
  // its Add button rides in the same shifted group.
  const modalShift = phone ? ' transform="translate(0 26)"' : '';
  const shell = phone ? _phoneShell(uid, l, TS_CAL_TAB, false) : _desktopShell(uid, l, TS_CAL_TAB, false);
  const toolbar = phone ? _bdayToolbarP(l) : _bdayToolbarD(l);
  const frame = phone
    ? _phoneBezel()
    : `<rect x="6" y="6" width="648" height="440" rx="14" fill="none" stroke="var(--border)"/>`;
  return `<svg class="groups-tip-scene-svg groups-tip-scene-${variant}" viewBox="${phone ? TS_PHONE_VB_BDAY : '0 0 660 452'}" role="img" aria-hidden="true">
    ${shell}
    ${toolbar}
    ${_bdayDow(l, phone)}
    ${_bdayCells(l, phone)}
    <g class="ts-anim">
    ${ringPlus}
    <g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', BDAY_KT_MENU, BDAY_DUR)}${menu}</g>
    ${ringRow}
    ${dimRect}
    <g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', BDAY_KT_MODAL, BDAY_DUR)}${_moveAnim('0 4; 0 4; 0 0; 0 0', '0; 0.31; 0.36; 1', BDAY_DUR)}<g${modalShift}>${modal}${ringAdd}</g></g>
    ${newChip}
    ${cellRing}
    </g>
    <g class="ts-static" display="none">
    ${dimStill}
    <g${modalShift}>${modalStill}</g>
    </g>
    </g>
    ${phone ? '</g>' : ''}
    ${frame}
  </svg>`;
}

// Event timeline (12s loop, the birthday scene's rhythm — the
// two tips play the same Calendar add flow): the month grid at
// rest · a ring on the Calendar toolbar's + button · the add
// menu drops with its Event row ringed · the add-event modal
// opens over the dimmed grid, its date and default times already
// filled (the form's own preset: the day, 09:00 to 10:00) — the
// title types in and the form's live summary lands · Add is
// ringed · the modal closes and the new event sits in its day
// cell as a chip showing its start time, the cell ringed · hold
// · the chip fades at the seam. The flow is the app's: the
// toolbar + menu is where events are added (opening a day first
// and using its own + menu is the same modal with that day
// pre-filled), and the modal's fields run in eventFieldsHTML's
// order — title, the Timed / All day switch, start and end, the
// timezone, the summary the form composes, the note.
const EVT_DUR = '12s';
const EVT_KT_MENU = '0; 0.10; 0.14; 0.28; 0.32; 1';
const EVT_KT_MODAL = '0; 0.31; 0.36; 0.68; 0.73; 1';
const EVT_KT_CHIP = '0; 0.72; 0.79; 0.93; 0.97; 1';
// The title's typing steps: one keystroke per character between
// 0.38 and 0.54, the clip and the cursor stepping together —
// the widths valued at these times are the measured DM Sans
// advances of "Yoga" (Y, Yo, Yog, Yoga), per modal below.
const EVT_KT_TYPE = '0; 0.38; 0.42; 0.46; 0.50; 0.54; 0.90; 0.94; 1';

/** One half of the event form's Timed / All day switch (events.js
 *  eventFieldsHTML's .event-mode): the icon and label centred as
 *  a group in the half, the label's width estimated from its
 *  length the way the toolbar estimates the month's. Desktop
 *  geometry; the phone card inlines its own. */
function _evtModeHalfD(cx, icon, text, active) {
  const gw = 14 + text.length * 4.9;
  const ix = Math.round((cx - gw / 2) * 10) / 10;
  const paint = active ? 'var(--text)' : 'var(--muted)';
  return `${_icon(icon, ix, 175.5, 11, paint)}<text x="${ix + 14}" y="185" font-size="8.5" font-weight="${active ? 600 : 400}" fill="${paint}">${text}</text>`;
}

/** The add-event modal (events.js addEventModalHTML +
 *  eventFieldsHTML): calendar-plus title, the title field, the
 *  mode switch (Timed active), the start and end columns — date
 *  over time, the arrow between them — the timezone select, the
 *  live summary, the note, and Cancel / Add. The date and the
 *  09:00 / 10:00 defaults are the form's own preset, so they
 *  stand filled from the first frame; `anim` carries the typing
 *  title and the landing summary, the still is the same card
 *  filled. Desktop geometry; the phone card is _evtModalP. */
function _evtModalD(uid, l, anim) {
  const titleField = anim
    ? `<defs><clipPath id="${uid}EType"><rect x="216" y="141" width="0" height="15"><animate attributeName="width" calcMode="discrete" keyTimes="${EVT_KT_TYPE}" values="0; 0; 7; 11; 16; 21; 21; 0; 0" dur="${EVT_DUR}" repeatCount="indefinite"/></rect></clipPath></defs><g clip-path="url(#${uid}EType)"><text x="216" y="152" font-size="10" fill="var(--text)">${l.evtTitle}</text></g><rect x="216" y="143" width="2" height="13" fill="var(--accent)"><animate attributeName="x" calcMode="discrete" keyTimes="${EVT_KT_TYPE}" values="216; 216; 223; 227; 232; 237; 237; 216; 216" dur="${EVT_DUR}" repeatCount="indefinite"/><animate attributeName="opacity" calcMode="discrete" keyTimes="0; 0.5" values="1; 0" dur="1.1s" repeatCount="indefinite"/></rect>`
    : `<text x="216" y="152" font-size="10" fill="var(--text)">${l.evtTitle}</text>`;
  const summary = `<rect x="208" y="314" width="244" height="22" rx="6" fill="var(--event-color)" opacity="0.08"/><rect x="208" y="314" width="244" height="22" rx="6" fill="none" stroke="var(--event-color)" opacity="0.3"/><text x="216" y="328" font-size="8.5" fill="var(--text)">${l.evtSummary}</text>`;
  const summaryField = anim
    ? `<g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', '0; 0.54; 0.58; 0.90; 0.94; 1', EVT_DUR)}${summary}</g>`
    : summary;
  return `<rect x="192" y="80" width="276" height="344" rx="12" fill="var(--surface)" stroke="var(--border)"/>
    ${_icon('calendar-plus', 208, 94, 15, 'var(--event-color)')}<text x="229" y="106" font-size="12" font-weight="700" fill="var(--text)">${l.addEvent}</text>
    <text x="208" y="130" font-size="8" fill="var(--muted)">${l.evtTitleLabel}</text>
    <rect x="208" y="136" width="244" height="24" rx="6" fill="var(--bg)" stroke="var(--border)"/>${titleField}
    <rect x="208" y="168" width="244" height="26" rx="8" fill="var(--bg)" stroke="var(--border)"/>
    <rect x="211" y="171" width="118" height="20" rx="6" fill="var(--surface)" stroke="var(--border)"/>
    ${_evtModeHalfD(270.5, 'clock', l.evtTimed, true)}
    ${_evtModeHalfD(389.5, 'calendar-days', l.evtAllDay, false)}
    <text x="208" y="210" font-size="8" fill="var(--muted)">${l.evtStartLabel}</text>
    <text x="340" y="210" font-size="8" fill="var(--muted)">${l.evtEndLabel}</text>
    <rect x="208" y="216" width="112" height="22" rx="6" fill="var(--bg)" stroke="var(--border)"/><text x="214" y="230" font-size="9" fill="var(--text)">${l.evtDate}</text>
    <rect x="340" y="216" width="112" height="22" rx="6" fill="var(--bg)" stroke="var(--border)"/><text x="346" y="230" font-size="9" fill="var(--text)">${l.evtDate}</text>
    ${_icon('arrow-right', 324, 247, 12, 'var(--muted)')}
    <rect x="208" y="242" width="112" height="22" rx="6" fill="var(--bg)" stroke="var(--border)"/><text x="214" y="256" font-size="9.5" fill="var(--text)">${l.evtStart}</text>
    <rect x="340" y="242" width="112" height="22" rx="6" fill="var(--bg)" stroke="var(--border)"/><text x="346" y="256" font-size="9.5" fill="var(--text)">${l.evtEnd}</text>
    <text x="208" y="280" font-size="8" fill="var(--muted)">${l.evtTzLabel}</text>
    <rect x="208" y="286" width="244" height="22" rx="6" fill="var(--bg)" stroke="var(--border)"/><text x="214" y="300" font-size="9" fill="var(--text)">${l.evtTimezone}</text>${_icon('chevron-down', 434, 292, 10, 'var(--muted)')}
    ${summaryField}
    <text x="208" y="350" font-size="8" fill="var(--muted)">${l.evtNoteLabel}</text>
    <rect x="208" y="356" width="244" height="26" rx="6" fill="var(--bg)" stroke="var(--border)"/>
    <rect x="344" y="390" width="50" height="22" rx="6" fill="var(--surface)" stroke="var(--border)"/><text x="369" y="404.5" font-size="8.5" text-anchor="middle" fill="var(--text)">${l.cancelBtn}</text>
    <rect x="402" y="390" width="50" height="22" rx="6" fill="var(--accent)"/><text x="427" y="404.5" font-size="8.5" font-weight="600" text-anchor="middle" fill="#fff">${l.addBtn}</text>`;
}

/** The same modal at phone geometry (252 wide). Under the real
 *  ≤480px layout the start and end columns stand side by side
 *  with no arrow between them. */
function _evtModalP(uid, l, anim) {
  const titleField = anim
    ? `<defs><clipPath id="${uid}EType"><rect x="43" y="178" width="0" height="14"><animate attributeName="width" calcMode="discrete" keyTimes="${EVT_KT_TYPE}" values="0; 0; 6.5; 10; 14.5; 18.5; 18.5; 0; 0" dur="${EVT_DUR}" repeatCount="indefinite"/></rect></clipPath></defs><g clip-path="url(#${uid}EType)"><text x="43" y="188" font-size="9" fill="var(--text)">${l.evtTitle}</text></g><rect x="43" y="180" width="1.8" height="12" fill="var(--accent)"><animate attributeName="x" calcMode="discrete" keyTimes="${EVT_KT_TYPE}" values="43; 43; 49.5; 53; 57.5; 61.5; 61.5; 43; 43" dur="${EVT_DUR}" repeatCount="indefinite"/><animate attributeName="opacity" calcMode="discrete" keyTimes="0; 0.5" values="1; 0" dur="1.1s" repeatCount="indefinite"/></rect>`
    : `<text x="43" y="188" font-size="9" fill="var(--text)">${l.evtTitle}</text>`;
  const summary = `<rect x="38" y="338" width="224" height="20" rx="5" fill="var(--event-color)" opacity="0.08"/><rect x="38" y="338" width="224" height="20" rx="5" fill="none" stroke="var(--event-color)" opacity="0.3"/><text x="45" y="351" font-size="8" fill="var(--text)">${l.evtSummary}</text>`;
  const summaryField = anim
    ? `<g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', '0; 0.54; 0.58; 0.90; 0.94; 1', EVT_DUR)}${summary}</g>`
    : summary;
  const modeHalf = (cx, icon, text, active) => {
    const gw = 14 + text.length * 4.6;
    const ix = Math.round((cx - gw / 2) * 10) / 10;
    const paint = active ? 'var(--text)' : 'var(--muted)';
    return `${_icon(icon, ix, 210.5, 10, paint)}<text x="${ix + 13}" y="219.5" font-size="8" font-weight="${active ? 600 : 400}" fill="${paint}">${text}</text>`;
  };
  return `<rect x="24" y="126" width="252" height="312" rx="12" fill="var(--surface)" stroke="var(--border)"/>
    ${_icon('calendar-plus', 38, 138, 13, 'var(--event-color)')}<text x="56" y="149" font-size="11" font-weight="700" fill="var(--text)">${l.addEvent}</text>
    <text x="38" y="168" font-size="7.5" fill="var(--muted)">${l.evtTitleLabel}</text>
    <rect x="38" y="174" width="224" height="22" rx="5" fill="var(--bg)" stroke="var(--border)"/>${titleField}
    <rect x="38" y="204" width="224" height="24" rx="7" fill="var(--bg)" stroke="var(--border)"/>
    <rect x="41" y="207" width="106" height="18" rx="5" fill="var(--surface)" stroke="var(--border)"/>
    ${modeHalf(95.5, 'clock', l.evtTimed, true)}
    ${modeHalf(204.5, 'calendar-days', l.evtAllDay, false)}
    <text x="38" y="242" font-size="7.5" fill="var(--muted)">${l.evtStartLabel}</text>
    <text x="156" y="242" font-size="7.5" fill="var(--muted)">${l.evtEndLabel}</text>
    <rect x="38" y="248" width="106" height="20" rx="5" fill="var(--bg)" stroke="var(--border)"/><text x="43" y="261" font-size="8" fill="var(--text)">${l.evtDate}</text>
    <rect x="156" y="248" width="106" height="20" rx="5" fill="var(--bg)" stroke="var(--border)"/><text x="161" y="261" font-size="8" fill="var(--text)">${l.evtDate}</text>
    <rect x="38" y="272" width="106" height="20" rx="5" fill="var(--bg)" stroke="var(--border)"/><text x="43" y="285" font-size="8.5" fill="var(--text)">${l.evtStart}</text>
    <rect x="156" y="272" width="106" height="20" rx="5" fill="var(--bg)" stroke="var(--border)"/><text x="161" y="285" font-size="8.5" fill="var(--text)">${l.evtEnd}</text>
    <text x="38" y="306" font-size="7.5" fill="var(--muted)">${l.evtTzLabel}</text>
    <rect x="38" y="312" width="224" height="20" rx="5" fill="var(--bg)" stroke="var(--border)"/><text x="43" y="325" font-size="8.5" fill="var(--text)">${l.evtTimezone}</text>${_icon('chevron-down', 246, 317, 9, 'var(--muted)')}
    ${summaryField}
    <text x="38" y="370" font-size="7.5" fill="var(--muted)">${l.evtNoteLabel}</text>
    <rect x="38" y="376" width="224" height="24" rx="5" fill="var(--bg)" stroke="var(--border)"/>
    <rect x="168" y="408" width="44" height="20" rx="5" fill="var(--surface)" stroke="var(--border)"/><text x="190" y="421.5" font-size="8" text-anchor="middle" fill="var(--text)">${l.cancelBtn}</text>
    <rect x="218" y="408" width="44" height="20" rx="5" fill="var(--accent)"/><text x="240" y="421.5" font-size="8" font-weight="600" text-anchor="middle" fill="#fff">${l.addBtn}</text>`;
}

function _eventScene(variant, l) {
  const phone = variant === 'phone';
  _tsUid = phone ? 'ep' : 'ed';
  const uid = _tsUid;
  // The add menu, its Event row tinted and (in the animated
  // layer) ringed; geometry per frame — the birthday scene's
  // menu with the emphasis on the other row.
  const menu = phone
    ? `<rect x="158" y="92" width="132" height="50" rx="8" fill="var(--surface)" stroke="var(--border)"/>
      ${_icon('cake', 167, 101, 11, 'var(--pink)')}<text x="182" y="110.5" font-size="8" fill="var(--text)">${l.addBirthday}</text>
      <rect x="162" y="119" width="124" height="21" rx="5" fill="var(--event-color)" opacity="0.10"/>
      ${_icon('calendar-plus', 167, 123.5, 11, 'var(--event-color)')}<text x="182" y="133" font-size="8" fill="var(--text)">${l.addEvent}</text>`
    : `<rect x="486" y="71" width="158" height="54" rx="8" fill="var(--surface)" stroke="var(--border)"/>
      ${_icon('cake', 496, 80.5, 12, 'var(--pink)')}<text x="512" y="90" font-size="8.5" fill="var(--text)">${l.addBirthday}</text>
      <rect x="490" y="99" width="150" height="23" rx="5" fill="var(--event-color)" opacity="0.10"/>
      ${_icon('calendar-plus', 496, 104.5, 12, 'var(--event-color)')}<text x="512" y="114" font-size="8.5" fill="var(--text)">${l.addEvent}</text>`;
  const ringPlus = phone
    ? `<rect x="248" y="67" width="25" height="23" rx="6" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0.85; 0; 0.85; 0; 0', '0; 0.025; 0.05; 0.075; 0.10; 1', EVT_DUR)}</rect>`
    : `<rect x="592" y="45" width="28" height="24" rx="7" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0.85; 0; 0.85; 0; 0', '0; 0.025; 0.05; 0.075; 0.10; 1', EVT_DUR)}</rect>`;
  const ringRow = phone
    ? `<rect x="160" y="117" width="128" height="25" rx="6" fill="none" stroke="var(--event-color)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.9; 0; 0.9; 0; 0', '0; 0.17; 0.195; 0.22; 0.245; 0.27; 1', EVT_DUR)}</rect>`
    : `<rect x="488" y="97" width="154" height="27" rx="7" fill="none" stroke="var(--event-color)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.9; 0; 0.9; 0; 0', '0; 0.17; 0.195; 0.22; 0.245; 0.27; 1', EVT_DUR)}</rect>`;
  const ringAdd = phone
    ? `<rect x="216" y="406" width="48" height="24" rx="7" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.9; 0; 0.9; 0; 0', '0; 0.60; 0.625; 0.65; 0.675; 0.70; 1', EVT_DUR)}</rect>`
    : `<rect x="400" y="388" width="54" height="26" rx="8" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.9; 0; 0.9; 0; 0', '0; 0.60; 0.625; 0.65; 0.675; 0.70; 1', EVT_DUR)}</rect>`;
  const dimRect = phone
    ? `<rect x="4" y="${_r2(4 - TS_PHONE_SHIFT)}" width="292" height="${TS_PHONE_H}" fill="#000" opacity="0">${_fadeAnim('0; 0; 0.22; 0.22; 0; 0', EVT_KT_MODAL, EVT_DUR)}</rect>`
    : `<rect x="6" y="6" width="648" height="440" fill="#000" opacity="0">${_fadeAnim('0; 0; 0.22; 0.22; 0; 0', EVT_KT_MODAL, EVT_DUR)}</rect>`;
  const dimStill = phone
    ? `<rect x="4" y="${_r2(4 - TS_PHONE_SHIFT)}" width="292" height="${TS_PHONE_H}" fill="#000" opacity="0.22"/>`
    : `<rect x="6" y="6" width="648" height="440" fill="#000" opacity="0.22"/>`;
  // The payoff: the new event as a chip in the 14th's cell — the
  // start time and the title, as the grid's chips read. The
  // desktop chip has the room for both; the phone chip is 30
  // wide, so its text clamps at the chip's edge, the app's own
  // narrow-cell outcome.
  const chipText = (t) => `<text x="8" y="${phone ? 8 : 9.5}" font-size="${phone ? 6.5 : 7.5}" fill="var(--text)">${t}</text>`;
  const newChip = phone
    ? `<g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', EVT_KT_CHIP, EVT_DUR)}${_moveAnim('0 3; 0 3; 0 0; 0 0; 0 3; 0 3', EVT_KT_CHIP, EVT_DUR)}<g transform="translate(254 225)"><clipPath id="${uid}EChip"><rect x="0" y="0" width="29" height="11"/></clipPath>${_calChip(30, 11, 'var(--event-color)', `<g clip-path="url(#${uid}EChip)">${chipText(`${l.evtStart} ${l.evtTitle}`)}</g>`)}</g></g>`
    : `<g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', EVT_KT_CHIP, EVT_DUR)}${_moveAnim('0 3; 0 3; 0 0; 0 0; 0 3; 0 3', EVT_KT_CHIP, EVT_DUR)}<g transform="translate(560 175)">${_calChip(80, 13, 'var(--event-color)', chipText(`${l.evtStart} ${l.evtTitle}`))}</g></g>`;
  const cellRing = phone
    ? `<rect x="248" y="207" width="42" height="99" rx="7" fill="none" stroke="var(--event-color)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.9; 0; 0.9; 0; 0', '0; 0.78; 0.805; 0.83; 0.855; 0.88; 1', EVT_DUR)}</rect>`
    : `<rect x="554" y="154" width="92" height="68" rx="8" fill="none" stroke="var(--event-color)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.9; 0; 0.9; 0; 0', '0; 0.78; 0.805; 0.83; 0.855; 0.88; 1', EVT_DUR)}</rect>`;
  const modal = phone ? _evtModalP(uid, l, true) : _evtModalD(uid, l, true);
  const modalStill = phone ? _evtModalP(uid, l, false) : _evtModalD(uid, l, false);
  // The phone frame's taller screen lets the modal sit nearer
  // the vertical centre, as the real sheet does; the ring on
  // its Add button rides in the same shifted group.
  const modalShift = phone ? ' transform="translate(0 26)"' : '';
  const shell = phone ? _phoneShell(uid, l, TS_CAL_TAB, false) : _desktopShell(uid, l, TS_CAL_TAB, false);
  const toolbar = phone ? _bdayToolbarP(l) : _bdayToolbarD(l);
  const frame = phone
    ? _phoneBezel()
    : `<rect x="6" y="6" width="648" height="440" rx="14" fill="none" stroke="var(--border)"/>`;
  return `<svg class="groups-tip-scene-svg groups-tip-scene-${variant}" viewBox="${phone ? TS_PHONE_VB_EVENT : '0 0 660 452'}" role="img" aria-hidden="true">
    ${shell}
    ${toolbar}
    ${_bdayDow(l, phone)}
    ${_bdayCells(l, phone)}
    <g class="ts-anim">
    ${ringPlus}
    <g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', EVT_KT_MENU, EVT_DUR)}${menu}</g>
    ${ringRow}
    ${dimRect}
    <g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', EVT_KT_MODAL, EVT_DUR)}${_moveAnim('0 4; 0 4; 0 0; 0 0', '0; 0.31; 0.36; 1', EVT_DUR)}<g${modalShift}>${modal}${ringAdd}</g></g>
    ${newChip}
    ${cellRing}
    </g>
    <g class="ts-static" display="none">
    ${dimStill}
    <g${modalShift}>${modalStill}</g>
    </g>
    </g>
    ${phone ? '</g>' : ''}
    ${frame}
  </svg>`;
}

// Privacy timeline (16s loop): the page at rest · a ring on the
// Work bucket header's ⋯ — a bucket's Privacy on screen setting
// rides behind that kebab, after Copy link, as the real header's
// overflow arranges it · the overflow menu drops · a ring on its
// Privacy row · the three-state popover takes the menu's place,
// anchored to the same kebab · a ring on Hidden · the popover
// closes and the bucket masks: the header name, the nav chip and
// the first row's text cross-fade to the fixed dots, an eye
// beside them — the structure (band colour, stats, counts, the
// dressing row, the Done toggle) never moves, as masking keeps
// structure and removes only words · masked hold · the gate is
// off on this device, so the reveal would be a plain tap — first
// it gets switched on: a ring on the app header's ⋯ · the header
// menu drops (Language, Toggle theme, Settings, Disconnect) · a
// ring on Settings · the Settings sheet opens on General, where
// the gate's group sits below Tabs, Language and Display: its
// label, its full hint, and the one button an unenrolled device
// shows, Turn on for this device · a ring on that button · the
// platform's own prompt rises over the sheet — turning the gate
// on enrols a credential, so the OS asks for the face before
// anything is stored — and the glyph answers with a check · the
// prompt fades: the group now reads On, with Turn off and Remove
// credential in the button's place, and the app's own toast
// confirms the gate is on · the sheet closes · a ring on the
// header eye · the screen dims and the platform's prompt rises
// again — now it guards the reveal — the check lands, the words
// cross-fade back as the prompt fades · hold, revealed — which
// is where the loop began. (Enabling also opens a ten-minute
// window in the real app; the loop's masked hold stands in for
// it lapsing, so the reveal still has to ask.) The still is the
// reveal moment: the bucket masked, the prompt up.
const PRIV_DUR = '16s';
// The two content layers share one timeline: the masked layer
// fades in as the Hidden choice lands, out as the gate lets the
// reveal through; the visible layer runs the exact inverse.
// Holds sit between the UI states; nothing dwells mid-motion.
const PRIV_KT_MASK = '0; 0.344; 0.375; 0.925; 0.95; 1';
const PRIV_KT_MENU = '0; 0.100; 0.113; 0.196; 0.210; 1';
const PRIV_KT_POP = '0; 0.206; 0.223; 0.327; 0.344; 1';
const PRIV_KT_APPMENU = '0; 0.468; 0.483; 0.540; 0.555; 1';
const PRIV_KT_SETTINGS = '0; 0.558; 0.583; 0.798; 0.823; 1';
const PRIV_KT_ENROL = '0; 0.655; 0.678; 0.738; 0.758; 1';
const PRIV_KT_ENROL_BADGE = '0; 0.700; 0.713; 0.740; 0.758; 1';
// The gate group's body swaps as enrolment lands: the enable
// button cross-fades out, the On line and its two buttons in.
const PRIV_KT_GATE_OFF = '0; 0.742; 0.762; 1';
const PRIV_KT_GATE_ON = '0; 0.742; 0.762; 1';
const PRIV_KT_TOAST = '0; 0.762; 0.778; 0.798; 0.823; 1';
const PRIV_KT_PROMPT = '0; 0.880; 0.897; 0.945; 0.960; 1';
const PRIV_KT_BADGE = '0; 0.912; 0.925; 0.948; 0.963; 1';
// privacy.js's PRIVACY_MASK: fixed width on purpose, so the
// placeholder leaks nothing about the length it covers.
const TS_MASK = '••••••••';

function _privVisAnim() { return _fadeAnim('1; 1; 0; 0; 1; 1', PRIV_KT_MASK, PRIV_DUR); }
function _privMaskAnim() { return _fadeAnim('0; 0; 1; 1; 0; 0', PRIV_KT_MASK, PRIV_DUR); }

/** The accent ring the scenes tap with, on the privacy beats. */
function _privRing(x, y, w, h, r, kt) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0">${_fadeAnim('0; 0; 0.9; 0; 0.9; 0; 0', kt, PRIV_DUR)}</rect>`;
}

/** Greedy word wrap for the Settings sheet's long strings: the
 *  gate's hint runs to several hundred characters, and its line
 *  count differs per language — the sheet's lower rows take
 *  their y from the count, so every language's sheet closes
 *  around its own text. `max` is a character budget per line,
 *  sized by the caller to its font and column width. */
function _wrapLines(text, max) {
  const lines = [];
  let cur = '';
  for (const w of String(text || '').split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length > max && cur) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** The Work card for the privacy scene, desktop (304×150, local
 *  origin): the standard card's chrome, but the header band
 *  carries its action icons — the real TODO header does, and
 *  this tip's actor rides among them — and the name and the
 *  first row exist twice, the real content and the masked
 *  rendering (dots + eye), cross-faded on PRIV_KT_MASK. The
 *  stats stay in the chrome: counts are structure, and masking
 *  keeps them. `still` paints the masked state only. */
function _privacyCardD(bucket, l, still) {
  const flag = bucket.flag
    ? _icon('flag', 12.5, 9.25, 9.5, bucket.flag)
    : _icon('flag', 12.5, 9.25, 9.5, 'var(--text)', 0.45);
  const maskedRow = `<rect x="0" y="0" width="284" height="28" rx="6" fill="var(--surface)" stroke="var(--border)"/>${_edgeBar(0, 0, 284, 28, 6, bucket.prio)}${flag}<text x="31" y="18" font-size="10" letter-spacing="2" fill="var(--text)" opacity="0.65">${TS_MASK}</text>${_icon('eye', 112, 8, 12, 'var(--text)', 0.8)}`;
  const maskedBits = `<text x="13" y="18" font-size="12" letter-spacing="2" fill="#fff" opacity="0.9">${TS_MASK}</text>${_icon('eye', 100, 10, 12, '#fff', 0.9)}<g transform="translate(10 74)">${maskedRow}</g>`;
  const vis = still ? '' : `<g>${_privVisAnim()}<text x="13" y="17" font-size="12.5" font-weight="600" fill="#fff">${bucket.name}</text><g transform="translate(10 74)">${_itemRowGroupD(bucket, 'text')}</g></g>`;
  const masked = still ? `<g>${maskedBits}</g>`
    : `<g opacity="0">${_privMaskAnim()}${maskedBits}${_privRing(96, 6, 20, 20, 5, '0; 0.838; 0.848; 0.858; 0.868; 0.880; 1')}</g>`;
  return `<rect x="0" y="0" width="304" height="150" rx="10" fill="var(--surface)"/>
    <rect x="0" y="0" width="304" height="150" rx="10" fill="${bucket.color}" opacity="0.05"/>
    <path d="${_bandPath(0, 0, 304, 36, 10)}" fill="${bucket.color}"/>
    <text x="13" y="30" font-size="8.5" fill="#fff" opacity="0.75">${bucket.stats}</text>
    ${_icon('share', 250, 10, 11, '#fff', 0.65)}${_icon('pencil', 268, 10, 11, '#fff', 0.65)}${_icon('more-vertical', 286, 10, 11, '#fff', 0.65)}
    ${vis}
    ${masked}
    ${_addRowD(l)}
    ${_itemRowD(bucket, 107, 'bar')}
    ${bucket.done ? `<rect x="10" y="134" width="284" height="1" fill="var(--border)"/><path d="M16 138 l0 8 l7 -4 z" fill="var(--muted)"/><text x="28" y="145.5" font-size="8.5" fill="var(--muted)">${l.doneLabel} (${bucket.done})</text>` : ''}
    <rect x="0" y="0" width="304" height="150" rx="10" fill="none" stroke="var(--border)"/>`;
}

/** The same card at phone geometry (272×104): the taller card's
 *  head and quick-add, then the layered first row and the
 *  dressing row. */
function _privacyCardP(bucket, l, still) {
  const flag = bucket.flag
    ? _icon('flag', 14.5, 5.25, 10.5, bucket.flag)
    : _icon('flag', 14.5, 5.25, 10.5, 'var(--text)', 0.45);
  const maskedRow = `<rect x="0" y="0" width="256" height="21" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_edgeBar(0, 0, 256, 21, 5, bucket.prio)}${flag}<text x="36" y="13.5" font-size="8.5" letter-spacing="1.5" fill="var(--text)" opacity="0.65">${TS_MASK}</text>${_icon('eye', 104, 4.5, 12, 'var(--text)', 0.8)}`;
  const maskedBits = `<text x="11" y="13" font-size="9.5" letter-spacing="1.5" fill="#fff" opacity="0.9">${TS_MASK}</text>${_icon('eye', 82, 7, 11, '#fff', 0.9)}<g transform="translate(8 56)">${maskedRow}</g>`;
  const vis = still ? '' : `<g>${_privVisAnim()}<text x="11" y="12.5" font-size="10.5" font-weight="600" fill="#fff">${bucket.name}</text><g transform="translate(8 56)">${_itemRowGroupP(bucket)}</g></g>`;
  const masked = still ? `<g>${maskedBits}</g>`
    : `<g opacity="0">${_privMaskAnim()}${maskedBits}${_privRing(78, 3, 19, 19, 5, '0; 0.838; 0.848; 0.858; 0.868; 0.880; 1')}</g>`;
  return `<rect x="0" y="0" width="272" height="104" rx="9" fill="var(--surface)"/>
    <rect x="0" y="0" width="272" height="104" rx="9" fill="${bucket.color}" opacity="0.05"/>
    <path d="${_bandPath(0, 0, 272, 27, 9)}" fill="${bucket.color}"/>
    <text x="11" y="23" font-size="7.5" fill="#fff" opacity="0.75">${bucket.stats}</text>
    ${_icon('share', 216, 8.5, 10, '#fff', 0.65)}${_icon('pencil', 234, 8.5, 10, '#fff', 0.65)}${_icon('more-vertical', 252, 8.5, 10, '#fff', 0.65)}
    ${vis}
    ${masked}
    ${_addRowP(l)}
    <g transform="translate(8 80)">${_barRowGroupP(bucket)}</g>
    <rect x="0" y="0" width="272" height="104" rx="9" fill="none" stroke="var(--border)"/>`;
}

/** The header overflow menu, desktop: the clones of the real
 *  overflow buttons — icon and title side by side — with the
 *  Privacy row ringed on its beat. The bucket's overflow holds
 *  Copy link, Privacy and Delete, in that order. */
function _privacyMenuD(l) {
  const rows = [['link', l.copyLink], ['eye', l.privacyTitle], ['trash-2', l.deleteLabel]];
  return `<rect x="182" y="136" width="140" height="88" rx="9" fill="var(--surface)" stroke="var(--border)"/>`
    + rows.map(([icon, label], i) => {
      const y = 144 + i * 24;
      return `${_icon(icon, 192, y + 6, 12, 'var(--text)')}<text x="210" y="${y + 16}" font-size="8.5" fill="var(--text)">${label}</text>`;
    }).join('')
    + _privRing(186, 166, 132, 26, 6, '0; 0.141; 0.151; 0.162; 0.172; 0.186; 1');
}

/** The same menu at phone geometry. */
function _privacyMenuP(l) {
  const rows = [['link', l.copyLink], ['eye', l.privacyTitle], ['trash-2', l.deleteLabel]];
  return `<rect x="156" y="168" width="130" height="78" rx="9" fill="var(--surface)" stroke="var(--border)"/>`
    + rows.map(([icon, label], i) => {
      const y = 174 + i * 22;
      return `${_icon(icon, 164, y + 5, 11, 'var(--text)')}<text x="180" y="${y + 15}" font-size="8" fill="var(--text)">${label}</text>`;
    }).join('')
    + _privRing(160, 194, 122, 24, 6, '0; 0.141; 0.151; 0.162; 0.172; 0.186; 1');
}

/** The three-state privacy popover, desktop: the small
 *  uppercase title, then Inherit / Hidden / Visible with their
 *  hints and the check on the current setting (Inherit), the
 *  Hidden row ringed on its beat. */
function _privacyPopoverD(l) {
  const options = [
    ['circle-off', l.privacyInherit, l.privacyInheritHint, true],
    ['eye-off', l.privacyHidden, l.privacyHiddenHint, false],
    ['eye', l.privacyVisible, l.privacyVisibleHint, false],
  ];
  return `<rect x="128" y="136" width="184" height="122" rx="10" fill="var(--surface)" stroke="var(--border)"/>
    <text x="140" y="153" font-size="7.5" font-weight="600" letter-spacing="0.5" fill="var(--muted)">${String(l.privacyTitle).toUpperCase()}</text>`
    + options.map(([icon, label, hint, current], i) => {
      const y = 161 + i * 31;
      return `${_icon(icon, 140, y + 5, 12, 'var(--text)')}<text x="158" y="${y + 12}" font-size="8.5" font-weight="600" fill="var(--text)">${label}</text><text x="158" y="${y + 23}" font-size="6.8" fill="var(--muted)">${hint}</text>${current ? _icon('check', 288, y + 6, 11, 'var(--accent)') : ''}`;
    }).join('')
    + _privRing(132, 190, 176, 31, 7, '0; 0.272; 0.282; 0.292; 0.303; 0.316; 1');
}

/** The same popover at phone geometry. */
function _privacyPopoverP(l) {
  const options = [
    ['circle-off', l.privacyInherit, l.privacyInheritHint, true],
    ['eye-off', l.privacyHidden, l.privacyHiddenHint, false],
    ['eye', l.privacyVisible, l.privacyVisibleHint, false],
  ];
  return `<rect x="102" y="168" width="174" height="112" rx="10" fill="var(--surface)" stroke="var(--border)"/>
    <text x="112" y="183" font-size="7" font-weight="600" letter-spacing="0.5" fill="var(--muted)">${String(l.privacyTitle).toUpperCase()}</text>`
    + options.map(([icon, label, hint, current], i) => {
      const y = 190 + i * 29;
      return `${_icon(icon, 112, y + 5, 11, 'var(--text)')}<text x="128" y="${y + 11}" font-size="8" font-weight="600" fill="var(--text)">${label}</text><text x="128" y="${y + 21}" font-size="6.2" fill="var(--muted)">${hint}</text>${current ? _icon('check', 256, y + 6, 10, 'var(--accent)') : ''}`;
    }).join('')
    + _privRing(106, 217, 166, 29, 7, '0; 0.272; 0.282; 0.292; 0.303; 0.316; 1');
}

/** The platform's biometric prompt, desktop: a dim over the
 *  window and the system's own card — scan-face glyph, its
 *  name, and the success check that lands as the verification
 *  goes through. The app presents none of this; the scene
 *  borrows the OS sheet the way the birthday scene borrows the
 *  app's modal. */
function _privacyPromptD(l, still, kt = PRIV_KT_PROMPT, badgeKt = PRIV_KT_BADGE) {
  const badge = `<circle cx="340" cy="206" r="8.5" fill="#22c55e"/>${_icon('check', 334, 200, 12, '#fff')}`;
  const card = `<rect x="252" y="158" width="156" height="126" rx="16" fill="var(--surface)" stroke="var(--border)"/>${_icon('scan-face', 307, 174, 46, 'var(--text)')}<text x="330" y="248" font-size="11.5" font-weight="600" text-anchor="middle" fill="var(--text)">${l.faceId}</text>`;
  if (still) return `<rect x="6" y="6" width="648" height="440" fill="#000" opacity="0.25"/>${card}${badge}`;
  return `<g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', kt, PRIV_DUR)}<rect x="6" y="6" width="648" height="440" fill="#000" opacity="0.25"/>${card}<g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', badgeKt, PRIV_DUR)}${badge}</g></g>`;
}

/** The same prompt at phone geometry: the dim runs the frame's
 *  full height, status bar included (the birthday scene's dim
 *  trick), and the card centres over the two cards' boundary. */
function _privacyPromptP(l, still, kt = PRIV_KT_PROMPT, badgeKt = PRIV_KT_BADGE) {
  const badge = `<circle cx="166" cy="240" r="8" fill="#22c55e"/>${_icon('check', 160.5, 234.5, 11, '#fff')}`;
  const card = `<rect x="77" y="196" width="146" height="114" rx="15" fill="var(--surface)" stroke="var(--border)"/>${_icon('scan-face', 129, 210, 42, 'var(--text)')}<text x="150" y="274" font-size="11" font-weight="600" text-anchor="middle" fill="var(--text)">${l.faceId}</text>`;
  const dim = `<rect x="4" y="${_r2(4 - TS_PHONE_SHIFT)}" width="292" height="${TS_PHONE_H}" fill="#000" opacity="0.25"/>`;
  if (still) return `${dim}${card}${badge}`;
  return `<g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', kt, PRIV_DUR)}${dim}${card}<g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', badgeKt, PRIV_DUR)}${badge}</g></g>`;
}

/** The app header's ⋯ menu, phone: the dropdown the header
 *  button opens — the Language section with its pills (EN the
 *  active one), Toggle theme, Settings, a divider, Disconnect.
 *  The Settings row is ringed on its beat (the ring rides in
 *  the builder, as the other menus' rings do). */
function _appMenuP(l) {
  const pills = ['EN', 'FR', 'ES'].map((p, i) =>
    `<rect x="${217 + i * 22}" y="71" width="19" height="13" rx="6.5" fill="var(--accent)" opacity="${i === 0 ? 0.14 : 0.05}"/><text x="${226.5 + i * 22}" y="80.5" font-size="6.5" font-weight="${i === 0 ? 700 : 500}" text-anchor="middle" fill="${i === 0 ? 'var(--accent)' : 'var(--muted)'}">${p}</text>`).join('');
  return `<rect x="118" y="64" width="170" height="108" rx="9" fill="var(--surface)" stroke="var(--border)"/>
    <text x="128" y="80.5" font-size="7.5" fill="var(--muted)">${l.langLabel}</text>${pills}
    ${_icon('moon', 128, 96, 11, '#6366f1')}<text x="144" y="105.5" font-size="8.5" fill="var(--text)">${l.themeLabel}</text>
    ${_icon('settings', 128, 120, 11, 'var(--text)')}<text x="144" y="129.5" font-size="8.5" fill="var(--text)">${l.settingsLabel}</text>
    <rect x="128" y="141.5" width="150" height="1" fill="var(--border)"/>
    ${_icon('log-out', 128, 150, 11, 'var(--text)')}<text x="144" y="159.5" font-size="8.5" fill="var(--text)">${l.disconnectLabel}</text>`
    + _privRing(122, 116, 162, 22, 6, '0; 0.488; 0.498; 0.508; 0.518; 0.532; 1');
}

/** The same dropdown at desktop geometry. */
function _appMenuD(l) {
  const pills = ['EN', 'FR', 'ES'].map((p, i) =>
    `<rect x="${566 + i * 25}" y="51" width="22" height="15" rx="7.5" fill="var(--accent)" opacity="${i === 0 ? 0.14 : 0.05}"/><text x="${577 + i * 25}" y="62" font-size="7" font-weight="${i === 0 ? 700 : 500}" text-anchor="middle" fill="${i === 0 ? 'var(--accent)' : 'var(--muted)'}">${p}</text>`).join('');
  return `<rect x="446" y="44" width="200" height="116" rx="9" fill="var(--surface)" stroke="var(--border)"/>
    <text x="458" y="62.5" font-size="8" fill="var(--muted)">${l.langLabel}</text>${pills}
    ${_icon('moon', 458, 79, 12, '#6366f1')}<text x="476" y="89.5" font-size="9" fill="var(--text)">${l.themeLabel}</text>
    ${_icon('settings', 458, 105, 12, 'var(--text)')}<text x="476" y="115.5" font-size="9" fill="var(--text)">${l.settingsLabel}</text>
    <rect x="458" y="127" width="176" height="1" fill="var(--border)"/>
    ${_icon('log-out', 458, 137, 12, 'var(--text)')}<text x="476" y="147.5" font-size="9" fill="var(--text)">${l.disconnectLabel}</text>`
    + _privRing(450, 100, 192, 22, 6, '0; 0.488; 0.498; 0.508; 0.518; 0.532; 1');
}

/** One .settings-data-btn clone: the control background, the
 *  border, the icon and label the real button paints. */
function _gateBtn(x, y, w, h, icon, label, font, iconSize) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="var(--settings-control-bg)" stroke="var(--border)"/>${_icon(icon, x + 8, y + (h - iconSize) / 2, iconSize, 'var(--text)')}<text x="${x + 14 + iconSize}" y="${y + h / 2 + font * 0.36}" font-size="${font}" fill="var(--text)">${label}</text>`;
}

/** The gate group inside Settings, shared shape at both
 *  geometries: the uppercase group label, the full hint wrapped
 *  to the column, then a body that cross-fades with enrolment —
 *  the single enable button an unenrolled device shows, then
 *  the On line with Turn off / Remove credential. Returns the
 *  markup and the y the body ends at, so the caller can close
 *  its sheet around the text its language produced. */
function _gateGroup(l, x, labelY, font, lh, maxChars, btnFont) {
  const hintLines = _wrapLines(l.gateHint, maxChars);
  const hint = hintLines.map((line, i) =>
    `<text x="${x}" y="${labelY + 13 + i * lh}" font-size="${font}" fill="var(--muted)">${line}</text>`).join('');
  const bodyY = labelY + 13 + hintLines.length * lh + 4;
  const enableW = Math.min(248, 44 + btnFont * 1.4 + String(l.gateEnable).length * btnFont * 0.55);
  const off = `<g>${_fadeAnim('1; 1; 0; 0', PRIV_KT_GATE_OFF, PRIV_DUR)}${_gateBtn(x, bodyY, enableW, btnFont * 2.8, 'lock', l.gateEnable, btnFont, btnFont * 1.4)}${_privRing(x - 4, bodyY - 4, enableW + 8, btnFont * 2.8 + 8, 8, '0; 0.598; 0.608; 0.618; 0.628; 0.642; 1')}</g>`;
  const onLines = _wrapLines(l.gateOn, maxChars);
  const disW = 38 + String(l.gateDisable).length * btnFont * 0.55;
  const remW = 38 + String(l.gateRemove).length * btnFont * 0.55;
  const btnY = bodyY + onLines.length * lh + 5;
  const on = `<g opacity="0">${_fadeAnim('0; 0; 1; 1', PRIV_KT_GATE_ON, PRIV_DUR)}`
    + onLines.map((line, i) => `<text x="${x}" y="${bodyY + 6 + i * lh}" font-size="${font}" fill="var(--muted)">${line}</text>`).join('')
    + _gateBtn(x, btnY, disW, btnFont * 2.6, 'eye', l.gateDisable, btnFont, btnFont * 1.3)
    + _gateBtn(x + disW + 8, btnY, remW, btnFont * 2.6, 'trash-2', l.gateRemove, btnFont, btnFont * 1.3)
    + `</g>`;
  return {
    html: `<text x="${x}" y="${labelY}" font-size="${font * 1.1}" font-weight="650" letter-spacing="0.5" fill="var(--muted)">${String(l.gateTitle).toUpperCase()}</text>${hint}${off}${on}`,
    bottom: Math.max(bodyY + btnFont * 2.8, btnY + btnFont * 2.6),
  };
}

/** The gate-on toast the app raises over the sheet: a dark
 *  pill, a check, and the gate_enabled words. */
function _gateToast(l, cx, y, font) {
  const w = 40 + String(l.gateEnabled).length * font * 0.58;
  return `<g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', PRIV_KT_TOAST, PRIV_DUR)}<rect x="${cx - w / 2}" y="${y}" width="${w}" height="${font * 2.6}" rx="${font * 1.3}" fill="var(--text)"/>${_icon('check', cx - w / 2 + 8, y + font * 0.65, font * 1.3, 'var(--bg)')}<text x="${cx + 7}" y="${y + font * 1.68}" font-size="${font}" font-weight="600" text-anchor="middle" fill="var(--bg)">${l.gateEnabled}</text></g>`;
}

/** The Settings sheet at phone geometry: the real modal's
 *  phone layout, taken from the ≤540px CSS, not the desktop
 *  panel shrunk — the container is 92vw of the screen (scene:
 *  268.64 of the 292-wide screen, 11.68 margins), the close button sits
 *  inside its top-right (right 14px, top 12px), the title and
 *  a horizontal nav row (General the active pane) over the
 *  content, the content inset by the sidebar's 16px padding
 *  (11.62 scene units: content x 27.3, inner right edge
 *  272.7). The real nav row scrolls horizontally inside that
 *  padding box, so the scene clips the row at the inner edge:
 *  a longer language's later tabs cut there, inside the sheet,
 *  never at the phone's outer edge. The pane's Tabs, Language
 *  and Display groups sit between the pane title and the gate
 *  group in the app; the scene leaves them out and puts the
 *  gate group under the title directly, the compression every
 *  scene makes to keep its subject at frame scale. The whole
 *  sheet rides one fade (dim included), on PRIV_KT_SETTINGS. */
function _settingsSheetP(l) {
  const nav = [
    ['settings', l.settingsGeneral, true], ['hard-drive', l.settingsData, false],
    ['bar-chart-3', l.settingsStats, false], ['bot', l.settingsAgents, false],
    ['user', l.settingsAccount, false],
  ];
  let nx = 27.3;
  const navHtml = nav.map(([icon, label, active]) => {
    const w = 13 + String(label).length * 4.4;
    const s = `${_icon(icon, nx, 69, 10, active ? 'var(--accent)' : 'var(--muted)')}<text x="${nx + 13}" y="77.5" font-size="8" font-weight="${active ? 650 : 500}" fill="${active ? 'var(--accent)' : 'var(--muted)'}">${label}</text>${active ? `<rect x="${nx}" y="84" width="${w}" height="2" rx="1" fill="var(--accent)"/>` : ''}`;
    nx += w + 13;
    return s;
  }).join('');
  const gate = _gateGroup(l, 27.3, 128, 6.4, 8.8, 64, 8.5);
  const bottom = gate.bottom + 50;
  return `<g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', PRIV_KT_SETTINGS, PRIV_DUR)}<rect x="4" y="${_r2(4 - TS_PHONE_SHIFT)}" width="292" height="${TS_PHONE_H}" fill="#000" opacity="0.25"/>
    <rect x="15.68" y="34" width="268.64" height="${bottom - 34}" rx="10.2" fill="var(--settings-bg)" stroke="var(--border)"/>
    <text x="27.3" y="57" font-size="13" font-weight="650" fill="var(--text)">${l.settingsTitle}</text>${_icon('x', 256.7, 47.1, 13, 'var(--muted)')}
    <clipPath id="${_tsUid}SetNav"><rect x="27.3" y="64" width="245.4" height="27"/></clipPath>
    <g clip-path="url(#${_tsUid}SetNav)">${navHtml}</g>
    <rect x="27.3" y="93" width="245.4" height="1" fill="var(--border)"/>
    <text x="27.3" y="114" font-size="11" font-weight="650" fill="var(--text)">${l.settingsGeneral}</text>
    ${gate.html}
    ${_gateToast(l, 150, bottom - 36, 7.5)}
    </g>`;
}

/** The Settings panel at desktop geometry: the real modal's
 *  two-column layout — the sidebar (title, the pane nav with
 *  General active) beside the content — at the window's scale. */
function _settingsPanelD(l) {
  const nav = [
    ['settings', l.settingsGeneral, true], ['hard-drive', l.settingsData, false],
    ['bar-chart-3', l.settingsStats, false], ['bot', l.settingsAgents, false],
    ['user', l.settingsAccount, false],
  ];
  const navHtml = nav.map(([icon, label, active], i) => {
    const y = 98 + i * 33;
    return `${active ? `<rect x="75" y="${y}" width="150" height="32" fill="var(--accent)" opacity="0.10"/><rect x="75" y="${y}" width="3" height="32" fill="var(--accent)"/>` : ''}${_icon(icon, 93, y + 10, 12, active ? 'var(--accent)' : 'var(--muted)')}<text x="111" y="${y + 20}" font-size="9.5" font-weight="${active ? 650 : 500}" fill="${active ? 'var(--accent)' : 'var(--muted)'}">${label}</text>`;
  }).join('');
  const gate = _gateGroup(l, 249, 118, 7, 9.8, 76, 9);
  return `<g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', PRIV_KT_SETTINGS, PRIV_DUR)}<rect x="6" y="6" width="648" height="440" fill="#000" opacity="0.25"/>
    <rect x="75" y="48" width="510" height="318" rx="14" fill="var(--settings-bg)" stroke="var(--border)"/>
    <path d="M 89 48 H 225 V 366 H 89 Q 75 366 75 352 V 62 Q 75 48 89 48 Z" fill="var(--settings-sidebar-bg)"/>
    <rect x="224" y="48" width="1" height="318" fill="var(--border)"/>
    <text x="93" y="82" font-size="13" font-weight="650" fill="var(--text)">${l.settingsTitle}</text>
    ${navHtml}
    ${_icon('x', 559, 60, 13, 'var(--muted)')}
    <text x="249" y="84" font-size="12.5" font-weight="650" fill="var(--text)">${l.settingsGeneral}</text>
    ${gate.html}
    ${_gateToast(l, 330, 322, 8)}
    </g>`;
}

/** A masked nav chip: the dots in the bucket's own colour,
 *  centred — the real nav chip swaps its label for the mask
 *  the same way. The placeholder is fixed-width, so the masked
 *  chip is wider than the word it covers. */
function _maskedChip(cx, cy, w, color) {
  return `<g transform="translate(${cx} ${cy})"><rect x="${-w / 2}" y="-11" width="${w}" height="22" rx="11" fill="${color}" opacity="0.12"/><text x="0" y="3.8" font-size="8.5" letter-spacing="1" text-anchor="middle" fill="${color}">${TS_MASK}</text></g>`;
}

function _privacyScene(variant, l) {
  const [work, projects, home, personal] = _tsBuckets(l);
  _tsUid = variant === 'phone' ? 'pp' : 'pd';
  if (variant === 'phone') {
    return `<svg class="groups-tip-scene-svg groups-tip-scene-phone" viewBox="${TS_PHONE_VB_PRIVACY}" role="img" aria-hidden="true">
      ${_phoneShell('pp', l)}
      ${_navChipAt(148, 106, 64, projects.color, projects.name, 9.5)}
      ${_navChipAt(207, 106, 44, home.color, home.name, 9.5)}
      ${_navChipAt(150, 130, 62, personal.color, personal.name, 9.5)}
      <g transform="translate(14 258)">${_bucketCardP2(projects, l)}</g>
      <g transform="translate(14 370)">${_bucketCardP2(home, l)}</g>
      <g transform="translate(14 482)">${_bucketCardP2(personal, l)}</g>
      <g class="ts-anim">
      <g>${_privVisAnim()}${_navChipAt(91, 106, 40, work.color, work.name, 9.5)}</g>
      <g opacity="0">${_privMaskAnim()}${_maskedChip(91, 106, 56, work.color)}</g>
      <g transform="translate(14 146)">${_privacyCardP(work, l, false)}</g>
      ${_privRing(262, 150, 18, 18, 5, '0; 0.028; 0.038; 0.048; 0.058; 0.072; 1')}
      <g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', PRIV_KT_MENU, PRIV_DUR)}${_privacyMenuP(l)}</g>
      <g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', PRIV_KT_POP, PRIV_DUR)}${_privacyPopoverP(l)}</g>
      ${_privRing(271, 36, 21, 21, 5, '0; 0.420; 0.430; 0.440; 0.450; 0.462; 1')}
      <g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', PRIV_KT_APPMENU, PRIV_DUR)}${_appMenuP(l)}</g>
      ${_settingsSheetP(l)}
      ${_privacyPromptP(l, false, PRIV_KT_ENROL, PRIV_KT_ENROL_BADGE)}
      ${_privacyPromptP(l, false)}
      </g>
      <g class="ts-static" display="none">
      ${_maskedChip(91, 106, 56, work.color)}
      <g transform="translate(14 146)">${_privacyCardP(work, l, true)}</g>
      ${_privacyPromptP(l, true)}
      </g>
      </g>
      </g>
      ${_phoneBezel()}
    </svg>`;
  }
  return `<svg class="groups-tip-scene-svg groups-tip-scene-desktop" viewBox="0 0 660 452" role="img" aria-hidden="true">
    ${_desktopShell('pd', l)}
    ${_navChipAt(291, 86, 70, projects.color, projects.name)}
    ${_navChipAt(356, 86, 48, home.color, home.name)}
    ${_navChipAt(420, 86, 68, personal.color, personal.name)}
    <g transform="translate(336 108)">${_bucketCardD(projects, l)}</g>
    <g transform="translate(20 270)">${_bucketCardD(home, l)}</g>
    <g transform="translate(336 270)">${_bucketCardD(personal, l)}</g>
    <g class="ts-anim">
    <g>${_privVisAnim()}${_navChipAt(228, 86, 44, work.color, work.name)}</g>
    <g opacity="0">${_privMaskAnim()}${_maskedChip(228, 86, 62, work.color)}</g>
    <g transform="translate(20 108)">${_privacyCardD(work, l, false)}</g>
    ${_privRing(302, 114, 19, 19, 5, '0; 0.028; 0.038; 0.048; 0.058; 0.072; 1')}
    <g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', PRIV_KT_MENU, PRIV_DUR)}${_privacyMenuD(l)}</g>
    <g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', PRIV_KT_POP, PRIV_DUR)}${_privacyPopoverD(l)}</g>
    ${_privRing(627, 12, 22, 22, 6, '0; 0.420; 0.430; 0.440; 0.450; 0.462; 1')}
    <g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', PRIV_KT_APPMENU, PRIV_DUR)}${_appMenuD(l)}</g>
    ${_settingsPanelD(l)}
    ${_privacyPromptD(l, false, PRIV_KT_ENROL, PRIV_KT_ENROL_BADGE)}
    ${_privacyPromptD(l, false)}
    </g>
    <g class="ts-static" display="none">
    ${_maskedChip(228, 86, 62, work.color)}
    <g transform="translate(20 108)">${_privacyCardD(work, l, true)}</g>
    ${_privacyPromptD(l, true)}
    </g>
    </g>
    <rect x="6" y="6" width="648" height="440" rx="14" fill="none" stroke="var(--border)"/>
  </svg>`;
}

// Swipe timeline (6.3s loop), paced on the app's real swipe
// navigation (js/main.js's swipe handler over js/utils.js's
// swipeDirection): rest on TODOs · a touch dot presses and
// flicks left — the real gesture is a quick flick (more than
// 60px sideways, under 500ms, mostly horizontal), judged at
// touchend, so the view does NOT follow the finger; the dot is
// the scene's finger, its travel stretched so the flick reads
// at scene scale · at the flick's end the switch lands the way
// switchView lands it: the old view is gone at once, the tab
// bar's tint and underline step to the new tab in the same
// instant, and the incoming view settles in from a 44px offset
// on the side the swipe came from, fading 0.45 → 1 over 280ms
// on cubic-bezier(0.22, 0.61, 0.36, 1) — _animateSwipedViewIn's
// own numbers · hold on Habits · the dot flicks right and the
// switch back lands the same way, from −44px · hold. The loop
// is symmetric, so it repeats with no seam. (Under
// prefers-reduced-motion the real switch is instant, and the
// stylesheet shows the still instead: the incoming view caught
// mid-settle, the dot at the flick's end.)
const SWIPE_DUR = '6.3s';
const SWIPE_EASE = '0.22 0.61 0.36 1';
const SWIPE_LIN = '0 0 1 1';
// The tab marks step at the two switch instants (1.30s, 4.45s).
const SWIPE_KT_TAB = '0; 0.2063; 0.2095; 0.7063; 0.7095; 1';
// The dot: fade in, flick, fade out — twice, mirrored.
const SWIPE_KT_DOT = '0; 0.1429; 0.1587; 0.2063; 0.2254; 0.6429; 0.6587; 0.7063; 0.7254; 1';
const SWIPE_KT_DOT_TRAVEL = '0; 0.1587; 0.2063; 0.6587; 0.7063; 1';

/** The TODOs view's slide: outgoing at the first switch (gone
 *  at once, no exit motion — the app hides it), incoming at the
 *  second (from −44px, the real 280ms settle on SWIPE_EASE). */
function _swipeTodosSlide() {
  const trSplines = [SWIPE_LIN, SWIPE_LIN, SWIPE_EASE, SWIPE_LIN].join('; ');
  const opSplines = [SWIPE_LIN, SWIPE_LIN, SWIPE_LIN, SWIPE_LIN, SWIPE_EASE, SWIPE_LIN].join('; ');
  return `<animateTransform attributeName="transform" type="translate" calcMode="spline" keySplines="${trSplines}" keyTimes="0; 0.7032; 0.7063; 0.7508; 1" values="0 0; 0 0; -44 0; 0 0; 0 0" dur="${SWIPE_DUR}" repeatCount="indefinite" additive="sum"/><animate attributeName="opacity" calcMode="spline" keySplines="${opSplines}" keyTimes="0; 0.2063; 0.2095; 0.7032; 0.7063; 0.7508; 1" values="1; 1; 0; 0; 0.45; 1; 1" dur="${SWIPE_DUR}" repeatCount="indefinite"/>`;
}

/** The Habits view's slide: incoming at the first switch (from
 *  +44px), outgoing at the second (gone at once). */
function _swipeHabitsSlide() {
  const trSplines = [SWIPE_LIN, SWIPE_EASE, SWIPE_LIN].join('; ');
  const opSplines = [SWIPE_LIN, SWIPE_LIN, SWIPE_EASE, SWIPE_LIN, SWIPE_LIN, SWIPE_LIN].join('; ');
  return `<animateTransform attributeName="transform" type="translate" calcMode="spline" keySplines="${trSplines}" keyTimes="0; 0.2063; 0.2508; 1" values="44 0; 44 0; 0 0; 0 0" dur="${SWIPE_DUR}" repeatCount="indefinite" additive="sum"/><animate attributeName="opacity" calcMode="spline" keySplines="${opSplines}" keyTimes="0; 0.2032; 0.2063; 0.2508; 0.7063; 0.7095; 1" values="0; 0; 0.45; 1; 1; 0; 0" dur="${SWIPE_DUR}" repeatCount="indefinite"/>`;
}

/** A tab's active marks (tint band + underline) at phone scale —
 *  the geometry _phoneShell paints for its active tab, drawn by
 *  the scene so the marks can step with the switch. */
function _swipeTabMarkP(idx) {
  const cellX = 36 + idx * 34;
  const v = _tabVar(TS_TABS[idx][0]);
  return `<path d="${_bandPath(cellX + 0.75, 33, 32.5, 26.5, 6)}" style="fill:${v}" opacity="0.08"/><rect x="${cellX + 7.25}" y="60" width="19.5" height="2" rx="1" style="fill:${v}"/>`;
}

/** The same marks at desktop scale, on _desktopTabCells'
 *  geometry — the shell's own active-tab rendering. */
function _swipeTabMarkD(l, idx) {
  const m = _desktopTabCells(l)[idx];
  const v = _tabVar(m.key);
  return `<path d="${_bandPath(m.cellX, 10.5, m.cellW, 26.5, 7)}" style="fill:${v}" opacity="0.08"/><rect x="${m.cellX + m.cellW * 0.2}" y="37.4" width="${m.cellW * 0.6}" height="2.2" rx="1.1" style="fill:${v}"/>`;
}

/** The TODOs toolbar at phone scale — the shell's own toolbar,
 *  drawn by the scene because the toolbar belongs to the view
 *  that slides. */
function _swipeTodosToolbarP(l) {
  return `<rect x="12" y="69" width="47" height="18" rx="9" fill="var(--accent)" opacity="0.12"/>
    <text x="20" y="81.5" font-size="8.5" font-weight="600" fill="var(--accent)">${l.pending}</text>
    ${_icon('moon', 65, 73.5, 9, '#6366f1')}
    <text x="77" y="81.5" font-size="8.5" fill="var(--text)" opacity="0.78">${l.snoozed}</text>
    <text x="122" y="81.5" font-size="8.5" fill="var(--muted)">${l.sort}</text>
    ${_icon('chevron-down', 172, 74.5, 7, 'var(--muted)')}
    ${_icon('folder-plus', 236, 72, 11, '#8b5cf6')}
    ${_icon('upload', 254, 72, 11, 'var(--text)')}
    ${_icon('search', 272, 72, 11, '#71717a')}`;
}

function _swipeTodosContentP(l) {
  const [work, projects, home, personal] = _tsBuckets(l);
  return `${_swipeTodosToolbarP(l)}
    ${_navChipAt(91, 106, 40, work.color, work.name, 9.5)}
    ${_navChipAt(148, 106, 64, projects.color, projects.name, 9.5)}
    ${_navChipAt(207, 106, 44, home.color, home.name, 9.5)}
    ${_navChipAt(150, 130, 62, personal.color, personal.name, 9.5)}
    <g transform="translate(14 146)">${_bucketCardP2(work, l)}</g>
    <g transform="translate(14 258)">${_bucketCardP2(projects, l)}</g>`;
}

function _swipeTodosContentD(l) {
  const [work, projects, home, personal] = _tsBuckets(l);
  return `<rect x="16" y="47" width="50" height="18" rx="9" fill="var(--accent)" opacity="0.12"/>
    <text x="24" y="59.5" font-size="9" font-weight="600" fill="var(--accent)">${l.pending}</text>
    ${_icon('moon', 74, 51, 10, '#6366f1')}
    <text x="88" y="59.5" font-size="9" fill="var(--text)" opacity="0.78">${l.snoozed}</text>
    <text x="140" y="59.5" font-size="9" fill="var(--muted)">${l.sort}</text>
    ${_icon('chevron-down', 196, 52, 8, 'var(--muted)')}
    ${_icon('folder-plus', 582, 50, 12, '#8b5cf6')}
    ${_icon('upload', 606, 50, 12, 'var(--text)')}
    ${_icon('search', 630, 50, 12, '#71717a')}
    ${_navChipAt(228, 86, 44, work.color, work.name)}
    ${_navChipAt(291, 86, 70, projects.color, projects.name)}
    ${_navChipAt(356, 86, 48, home.color, home.name)}
    ${_navChipAt(420, 86, 68, personal.color, personal.name)}
    <g transform="translate(20 108)">${_bucketCardD(work, l)}</g>
    <g transform="translate(336 108)">${_bucketCardD(projects, l)}</g>
    <g transform="translate(20 270)">${_bucketCardD(home, l)}</g>
    <g transform="translate(336 270)">${_bucketCardD(personal, l)}</g>
    <text x="20" y="437" font-size="10" fill="var(--muted)">${l.swipeHint}</text>`;
}

/** The Habits toolbar at phone scale, from the real page (the
 *  gallery's habits render): filter pills on one line — All
 *  active on the accent wash — the sort select under them at
 *  the left, the ghost cluster on the first row's right and
 *  Search under it. Pill widths are estimated from the label,
 *  the desktop shell's own technique, so the long languages
 *  (FR "Aujourd'hui") lay out instead of colliding. */
function _swipeHabitsToolbarP(l) {
  const pills = [[l.habitsAll, true], [l.habitsOverdue, false], [l.habitsToday, false], [l.habitsTomorrow, false]];
  let x = 12, out = '';
  for (const [label, active] of pills) {
    const w = Math.round(14 + label.length * 4.6);
    out += `${active ? `<rect x="${x}" y="69" width="${w}" height="18" rx="9" fill="var(--accent)" opacity="0.12"/>` : ''}<text x="${x + 7}" y="81.5" font-size="8.5" font-weight="${active ? 600 : 500}" fill="${active ? 'var(--accent)' : 'var(--text)'}"${active ? '' : ' opacity="0.78"'}>${label}</text>`;
    x += w + 4;
  }
  return out
    + `<text x="12" y="103" font-size="8.5" fill="var(--muted)">${l.habitsSort}</text>`
    + _icon('chevron-down', 16 + Math.round(l.habitsSort.length * 4.6), 97.5, 7, 'var(--muted)')
    + _icon('plus', 236, 72, 11, 'var(--text)')
    + _icon('upload', 254, 72, 11, 'var(--text)')
    + _icon('folder-plus', 272, 72, 11, '#8b5cf6')
    + _icon('search', 272, 90, 11, '#71717a');
}

/** The Habits toolbar at desktop scale: one line — pills, the
 *  sort select after them, the ghost cluster at the right. */
function _swipeHabitsToolbarD(l) {
  const pills = [[l.habitsAll, true], [l.habitsOverdue, false], [l.habitsToday, false], [l.habitsTomorrow, false]];
  let x = 16, out = '';
  for (const [label, active] of pills) {
    const w = Math.round(16 + label.length * 5);
    out += `${active ? `<rect x="${x}" y="47" width="${w}" height="18" rx="9" fill="var(--accent)" opacity="0.12"/>` : ''}<text x="${x + 8}" y="59.5" font-size="9" font-weight="${active ? 600 : 500}" fill="${active ? 'var(--accent)' : 'var(--text)'}"${active ? '' : ' opacity="0.78"'}>${label}</text>`;
    x += w + 4;
  }
  return out
    + `<text x="${x + 6}" y="59.5" font-size="9" fill="var(--muted)">${l.habitsSort}</text>`
    + _icon('chevron-down', x + 12 + Math.round(l.habitsSort.length * 5), 52, 8, 'var(--muted)')
    + _icon('plus', 558, 50, 12, 'var(--text)')
    + _icon('upload', 582, 50, 12, 'var(--text)')
    + _icon('folder-plus', 606, 50, 12, '#8b5cf6')
    + _icon('search', 630, 50, 12, '#71717a');
}

/** A phone habit card (272×104): the bucket card's anatomy with
 *  the Habits page's own rows — the quick-add (its placeholder,
 *  the plus and share buttons the real row carries) and one
 *  habit row: name, the frequency line under it, and the round
 *  Done check at the right. The header's second line is the
 *  app's own category stats ("N habits"). */
function _habitCardP(bucket, l, name, count) {
  return `<rect x="0" y="0" width="272" height="104" rx="9" fill="var(--surface)"/>
    <rect x="0" y="0" width="272" height="104" rx="9" fill="${bucket.color}" opacity="0.05"/>
    <path d="${_bandPath(0, 0, 272, 27, 9)}" fill="${bucket.color}"/>
    <text x="11" y="12.5" font-size="10.5" font-weight="600" fill="#fff">${bucket.name}</text>
    <text x="11" y="23" font-size="7.5" fill="#fff" opacity="0.75">${count} ${l.habitsWord}</text>
    ${_icon('share', 216, 8.5, 10, '#fff', 0.65)}${_icon('pencil', 234, 8.5, 10, '#fff', 0.65)}${_icon('more-vertical', 252, 8.5, 10, '#fff', 0.65)}
    <rect x="10" y="32" width="192" height="19" rx="4" fill="var(--bg)" stroke="var(--border)"/>
    <text x="17" y="45" font-size="8" fill="var(--muted)">${l.addHabit}</text>
    <rect x="207" y="32" width="19" height="19" rx="4" fill="var(--surface)" stroke="var(--border)"/>${_icon('plus', 211.75, 36.75, 9.5, 'var(--text)')}
    <rect x="231" y="32" width="19" height="19" rx="4" fill="var(--surface)" stroke="var(--border)"/>${_icon('share', 235.75, 36.75, 9.5, '#6366f1')}
    <g transform="translate(8 56)"><rect x="0" y="0" width="256" height="42" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_edgeBar(0, 0, 256, 42, 5, bucket.color)}
    <text x="14" y="18" font-size="9" font-weight="600" fill="var(--text)">${name}</text>
    <text x="14" y="32" font-size="7.5" font-style="italic" fill="var(--muted)">${l.freqDaily}</text>
    <circle cx="234" cy="21" r="9" fill="none" stroke="var(--muted)" stroke-width="1.5"/>${_icon('check', 229.5, 16.5, 9, 'var(--muted)')}</g>
    <rect x="0" y="0" width="272" height="104" rx="9" fill="none" stroke="var(--border)"/>`;
}

/** The same card at desktop scale (304×150): the habit row
 *  full, a second row as dressing under it. */
function _habitCardD(bucket, l, name, count) {
  return `<rect x="0" y="0" width="304" height="150" rx="10" fill="var(--surface)"/>
    <rect x="0" y="0" width="304" height="150" rx="10" fill="${bucket.color}" opacity="0.05"/>
    <path d="${_bandPath(0, 0, 304, 36, 10)}" fill="${bucket.color}"/>
    <text x="13" y="17" font-size="12.5" font-weight="600" fill="#fff">${bucket.name}</text>
    <text x="13" y="30" font-size="8.5" fill="#fff" opacity="0.75">${count} ${l.habitsWord}</text>
    <rect x="12" y="44" width="196" height="23" rx="5" fill="var(--bg)" stroke="var(--border)"/>
    <text x="20" y="59" font-size="9" fill="var(--muted)">${l.addHabit}</text>
    <rect x="214" y="44" width="23" height="23" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_icon('plus', 220, 50, 11, 'var(--text)')}
    <rect x="242" y="44" width="23" height="23" rx="5" fill="var(--surface)" stroke="var(--border)"/>${_icon('share', 248, 50, 11, '#6366f1')}
    <g transform="translate(10 74)"><rect x="0" y="0" width="284" height="44" rx="6" fill="var(--surface)" stroke="var(--border)"/>${_edgeBar(0, 0, 284, 44, 6, bucket.color)}
    <text x="14" y="19" font-size="9.5" font-weight="600" fill="var(--text)">${name}</text>
    <text x="14" y="34" font-size="8" font-style="italic" fill="var(--muted)">${l.freqDaily}</text>
    <circle cx="258" cy="22" r="10" fill="none" stroke="var(--muted)" stroke-width="1.5"/>${_icon('check', 253, 17, 10, 'var(--muted)')}</g>
    <g transform="translate(10 124)"><rect x="0" y="0" width="284" height="20" rx="6" fill="var(--surface)" stroke="var(--border)"/>${_edgeBar(0, 0, 284, 20, 6, bucket.color)}<rect x="14" y="7" width="${bucket.bar}" height="6" rx="3" fill="var(--border)"/></g>
    <rect x="0" y="0" width="304" height="150" rx="10" fill="none" stroke="var(--border)"/>`;
}

function _swipeHabitsContentP(l) {
  const [work, projects, home, personal] = _tsBuckets(l);
  return `${_swipeHabitsToolbarP(l)}
    ${_navChipAt(91, 118, 40, work.color, work.name, 9.5)}
    ${_navChipAt(148, 118, 64, projects.color, projects.name, 9.5)}
    ${_navChipAt(207, 118, 44, home.color, home.name, 9.5)}
    ${_navChipAt(150, 142, 62, personal.color, personal.name, 9.5)}
    <g transform="translate(14 158)">${_habitCardP(work, l, l.habitWork, 3)}</g>
    <g transform="translate(14 270)">${_habitCardP(projects, l, l.habitProjects, 2)}</g>`;
}

function _swipeHabitsContentD(l) {
  const [work, projects, home, personal] = _tsBuckets(l);
  return `${_swipeHabitsToolbarD(l)}
    ${_navChipAt(228, 86, 44, work.color, work.name)}
    ${_navChipAt(291, 86, 70, projects.color, projects.name)}
    ${_navChipAt(356, 86, 48, home.color, home.name)}
    ${_navChipAt(420, 86, 68, personal.color, personal.name)}
    <g transform="translate(20 108)">${_habitCardD(work, l, l.habitWork, 3)}</g>
    <g transform="translate(336 108)">${_habitCardD(projects, l, l.habitProjects, 4)}</g>
    <g transform="translate(20 270)">${_habitCardD(home, l, l.habitHome, 2)}</g>
    <g transform="translate(336 270)">${_habitCardD(personal, l, l.habitPersonal, 3)}</g>`;
}

function _swipeScene(variant, l) {
  const phone = variant === 'phone';
  _tsUid = phone ? 'sp' : 'sd';
  const uid = _tsUid;
  const todosMark = phone ? _swipeTabMarkP(TS_ACTIVE_TAB) : _swipeTabMarkD(l, TS_ACTIVE_TAB);
  const habitsMark = phone ? _swipeTabMarkP(2) : _swipeTabMarkD(l, 2);
  const todosContent = phone ? _swipeTodosContentP(l) : _swipeTodosContentD(l);
  const habitsContent = phone ? _swipeHabitsContentP(l) : _swipeHabitsContentD(l);
  const dotX = phone ? 215 : 430, dotY = phone ? 215 : 250;
  const dotDx = phone ? -110 : -190;
  const dot = `<circle r="15" fill="none" stroke="var(--accent)" stroke-width="2" opacity="0.55"/><circle r="9" fill="var(--text)" opacity="0.22"/>`;
  const anim = `<g class="ts-anim">
    <g>${_fadeAnim('1; 1; 0; 0; 1; 1', SWIPE_KT_TAB, SWIPE_DUR)}${todosMark}</g>
    <g opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0', SWIPE_KT_TAB, SWIPE_DUR)}${habitsMark}</g>
    <g>${_swipeTodosSlide()}${todosContent}</g>
    <g opacity="0">${_swipeHabitsSlide()}${habitsContent}</g>
    <g transform="translate(${dotX} ${dotY})" opacity="0">${_fadeAnim('0; 0; 1; 1; 0; 0; 1; 1; 0; 0', SWIPE_KT_DOT, SWIPE_DUR)}${_moveAnim(`0 0; 0 0; ${dotDx} 0; ${dotDx} 0; 0 0; 0 0`, SWIPE_KT_DOT_TRAVEL, SWIPE_DUR, TS_LINEAR)}${dot}</g>
    </g>`;
  const still = `<g class="ts-static" display="none">
    ${habitsMark}
    <g transform="translate(${phone ? 16 : 18} 0)" opacity="0.72">${habitsContent}</g>
    <g transform="translate(${dotX + dotDx} ${dotY})">${dot}</g>
    </g>`;
  if (phone) {
    return `<svg class="groups-tip-scene-svg groups-tip-scene-phone" viewBox="${TS_PHONE_VB_SWIPE}" role="img" aria-hidden="true">
      ${_phoneShell(uid, l, -1, false)}
      ${anim}
      ${still}
      </g>
      </g>
      ${_phoneBezel()}
    </svg>`;
  }
  return `<svg class="groups-tip-scene-svg groups-tip-scene-desktop" viewBox="0 0 660 452" role="img" aria-hidden="true">
    ${_desktopShell(uid, l, -1, false)}
    ${anim}
    ${still}
    </g>
    <rect x="6" y="6" width="648" height="440" rx="14" fill="none" stroke="var(--border)"/>
  </svg>`;
}

/** The simulator for a tip scene in one frame ('desktop' | 'phone').
 *  Labels carry the scene's own words, already translated by the
 *  caller: the tab names, the toolbar's words, the bucket names and
 *  item texts, the drag hint, the sentence around the rendered
 *  link, the birthday and event scenes' Calendar and modal
 *  words, the privacy scene's popover, menu, prompt and
 *  Settings words, and the swipe scene's Habits words.
 *  Anything missing falls back to the app's English. */
export function tipSceneSvg(scene, variant, labels = {}) {
  const l = {
    work: labels.work || 'Work', home: labels.home || 'Home',
    personal: labels.personal || 'Personal', projects: labels.projects || 'Projects',
    hint: labels.hint || '', visit: labels.visit || 'Visit', today: labels.today || 'today',
    becomes: labels.becomes || '',
    tabs: labels.tabs || TS_TABS.map(t => t[2]),
    pending: labels.pending || 'Pending', snoozed: labels.snoozed || 'Snoozed',
    sort: labels.sort || 'Manual order', addTodo: labels.addTodo || 'Add a TODO...',
    pendingWord: labels.pendingWord || 'pending', doneWord: labels.doneWord || 'done',
    doneLabel: labels.doneLabel || 'Done',
    itemWork: labels.itemWork || 'Prepare slides for the standup',
    itemProjects: labels.itemProjects || 'Ship the new release',
    itemHome: labels.itemHome || 'Fix the leaking tap',
    itemPersonal: labels.itemPersonal || 'Call the bank',
    // The birthday scene's words: the Calendar toolbar and the
    // add-birthday modal, the month it shows, and the birthday
    // being added (a name and a date — data, not UI text).
    monthLabel: labels.monthLabel || 'March 2027', monthName: labels.monthName || 'March',
    yearLabel: labels.yearLabel || '2027',
    dow: labels.dow || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    todayBtn: labels.todayBtn || 'Today',
    addBirthday: labels.addBirthday || 'Add Birthday', addEvent: labels.addEvent || 'Add Event',
    nameLabel: labels.nameLabel || 'Name', bdayLabel: labels.bdayLabel || 'Birthday',
    noteLabel: labels.noteLabel || 'Note (optional)',
    addBtn: labels.addBtn || 'Add', cancelBtn: labels.cancelBtn || 'Cancel',
    bdayName: labels.bdayName || 'Emma', bdayDate: labels.bdayDate || '3/14/1990',
    bdayTurns: labels.bdayTurns || 'Turns 37',
    bdayExisting: labels.bdayExisting || 'Léa',
    calEvent: labels.calEvent || 'Team lunch', calTime: labels.calTime || '12:30',
    // The event scene's words: the add-event modal's own labels,
    // and the event being added (a title and a date — data, not
    // UI text; the times are the form's 09:00 / 10:00 defaults,
    // and the summary is the string the form itself composes).
    evtTitle: labels.evtTitle || 'Yoga',
    evtTitleLabel: labels.evtTitleLabel || 'Title',
    evtDate: labels.evtDate || '3/14/2027',
    evtStart: labels.evtStart || '09:00', evtEnd: labels.evtEnd || '10:00',
    evtTimed: labels.evtTimed || 'Timed', evtAllDay: labels.evtAllDay || 'All day',
    evtStartLabel: labels.evtStartLabel || 'Start', evtEndLabel: labels.evtEndLabel || 'End',
    evtTzLabel: labels.evtTzLabel || 'Timezone',
    evtTimezone: labels.evtTimezone || 'Europe/Paris',
    evtSummary: labels.evtSummary || 'Sun, Mar 14 · 09:00 – 10:00 Paris',
    evtNoteLabel: labels.evtNoteLabel || 'Note',
    // The privacy scene's words: the popover's title, its three
    // states and their hints, and the overflow menu's rows — the
    // app's own privacy strings. Face ID is the platform's name
    // for its prompt, the same in every language.
    privacyTitle: labels.privacyTitle || 'Privacy on screen',
    privacyInherit: labels.privacyInherit || 'Inherit',
    privacyHidden: labels.privacyHidden || 'Hidden',
    privacyVisible: labels.privacyVisible || 'Visible',
    privacyInheritHint: labels.privacyInheritHint || 'Follow whatever contains it',
    privacyHiddenHint: labels.privacyHiddenHint || 'Mask the content until you reveal it',
    privacyVisibleHint: labels.privacyVisibleHint || 'Always show, even inside something hidden',
    copyLink: labels.copyLink || 'Copy link', deleteLabel: labels.deleteLabel || 'Delete',
    faceId: labels.faceId || 'Face ID',
    // The gate-enabling beat's words: the header menu's rows,
    // the Settings pane's title and nav, and the gate group's
    // own strings — label, hint, the enable button, the On
    // line, its two buttons and the gate-on toast — all the
    // app's strings, from the menu and privacy namespaces.
    langLabel: labels.langLabel || 'Language',
    themeLabel: labels.themeLabel || 'Toggle theme',
    settingsLabel: labels.settingsLabel || 'Settings',
    disconnectLabel: labels.disconnectLabel || 'Disconnect',
    settingsTitle: labels.settingsTitle || 'Settings',
    settingsGeneral: labels.settingsGeneral || 'General',
    settingsData: labels.settingsData || 'Data',
    settingsStats: labels.settingsStats || 'Stats',
    settingsAgents: labels.settingsAgents || 'Agents',
    settingsAccount: labels.settingsAccount || 'Account',
    gateTitle: labels.gateTitle || 'Biometric gate for hidden items',
    gateHint: labels.gateHint || 'Ask this device to verify you (Face ID, Touch ID, fingerprint, or the device PIN) before revealing anything hidden. One verification opens reveals for 10 minutes. This device only, and a gate, not encryption: it keeps casual hands out of your hidden items, but your data is not encrypted and anyone determined, with your unlocked device, can get past it.',
    gateEnable: labels.gateEnable || 'Turn on for this device',
    gateOn: labels.gateOn || 'On for this device. Revealing hidden content asks this device to verify you first.',
    gateDisable: labels.gateDisable || 'Turn off',
    gateRemove: labels.gateRemove || 'Remove credential',
    gateEnabled: labels.gateEnabled || 'Biometric gate on for this device',
    // The swipe scene's words: the Habits page the swipe lands
    // on — its filter pills, its sort, its quick-add, one habit
    // per bucket with the frequency line — and the desktop
    // frame's gesture hint, all the app's own strings.
    habitsAll: labels.habitsAll || 'All', habitsOverdue: labels.habitsOverdue || 'Overdue',
    habitsToday: labels.habitsToday || 'Today', habitsTomorrow: labels.habitsTomorrow || 'Tomorrow',
    habitsSort: labels.habitsSort || 'Next due',
    addHabit: labels.addHabit || 'Add a habit...',
    freqDaily: labels.freqDaily || 'Daily',
    habitsWord: labels.habitsWord || 'habits',
    habitWork: labels.habitWork || 'Clear the inbox',
    habitProjects: labels.habitProjects || 'Practice piano',
    habitHome: labels.habitHome || 'Water the plants',
    habitPersonal: labels.habitPersonal || 'Read before bed',
    swipeHint: labels.swipeHint || 'Swipe left or right',
  };
  const svg = scene === 'link' ? _linkScene(variant, l)
    : scene === 'itemdrag' ? _itemDragScene(variant, l)
    : scene === 'birthday' ? _birthdayScene(variant, l)
    : scene === 'event' ? _eventScene(variant, l)
    : scene === 'privacy' ? _privacyScene(variant, l)
    : scene === 'swipe' ? _swipeScene(variant, l)
    : _dragScene(variant, l);
  // The builders indent for readability; the shipped scene is one
  // inline SVG, so the inter-tag whitespace (never rendered — text
  // nodes keep theirs) is collapsed on the way out.
  return svg.replace(/>\s+</g, '><');
}
