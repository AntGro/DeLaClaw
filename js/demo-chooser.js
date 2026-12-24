// ===================================================================
// DEMO CHOOSER — lets users pick generic or personalised demo data
// ===================================================================
import { t, getLang } from './i18n.js';
import { lucideIcon } from './icons.js';
import { llmServiceButtons } from './llm-services.js';
import { computeNextDue, isStructuredRule, normalizeFrequencyRule } from './habits.js';
import { addDays, localTimeZone, wallTimeToInstant } from './calendar-pure.js';
import { parsePaoCode } from './pao-pure.js';

// ── Prompt generators (EN / FR / ES) ──────────────────────────────

function buildPrompt(lang) {
  const today = new Date().toISOString().slice(0, 10);
  const schema = `{
  "todos": [
    { "text": "To-do item", "priority": "urgent|high|medium|low|normal", "category": "Category", "due_date": "YYYY-MM-DD or null" }
  ],
  "habits": [
    { "name": "Habit name", "frequency_rule": "see below", "category": "Category" }
  ],
  "flashcards": [
    { "deck": "Deck Name", "front": "Question", "back": "Answer" }
  ],
  "texts": [
    { "deck": "Poetry", "title": "Text title", "author": "optional", "content": "first line\\nsecond line\\n..." }
  ],
  "pao": [
    { "name": "PAO — numbers", "code": "optional, exactly 10 letters, 0 first, e.g. OABCDESGHN", "entries": [
      { "number": 49, "person": "Dana Norton", "action": "juggling", "object": "a teapot" }
    ] }
  ],
  "birthdays": [
    { "name": "Person Name", "birthday": "YYYY-MM-DD", "note": "optional" }
  ],
  "events": [
    { "title": "Event title", "note": "optional", "all_day": true, "start_date": "YYYY-MM-DD", "end_date": "YYYY-MM-DD" },
    { "title": "Timed event", "note": "optional", "all_day": false, "date": "YYYY-MM-DD", "start_time": "HH:MM", "end_date": "YYYY-MM-DD (optional, defaults to date)", "end_time": "HH:MM", "timezone": "IANA timezone, e.g. Europe/London" }
  ],
  "lists": [
    { "name": "List Name", "color": "#hex", "kind": "bucket", "parent": null }
  ],
  "list_items": [
    { "list_name": "List Name", "text": "Item text", "attachments": [{ "name": "file.pdf", "url": "https://drive.google.com/file/d/..." }] }
  ]
}`;

  const freqRules = `Frequency rules for habits (pick the best fit):
  "daily", "weekly:Mon,Fri", "every_N_weeks:2:Sat", "monthly:15", "every_N_months:3:1", "every_N_months:6:28", "yearly:04-01"`;

  const prompts = {
    en: `I'm trying out DeLaClaw, a personal life-management app (https://github.com/AntGro/DeLaClaw). Generate personalised demo data so I can see the app with content relevant to my life.

**Personalise for me.** Use what you know about me — age, gender, location, profession, education, hobbies, interests — to shape the content. If you don't know something, make a reasonable assumption that feels coherent (e.g. pick a city, a profession, a few hobbies) and generate data that fits that persona.

Generate 3–5 items per category. Use today (${today}) as reference for dates. IDs and timestamps are auto-generated — don't include them. For list_items, set "list_name" to the list's name.

**Sections.** Buckets can be grouped into nested sections. For TODOs and Habits, write a category as a path to nest it, e.g. "Reading > Fiction": include one section holding two buckets, plus one bucket nested two levels deep, e.g. "Reading > Non-Fiction > History". For Lists, add one list with "kind": "section" and give two other lists "parent" set to that section's name; list items always belong to a bucket list, never to a section.

**Habits & chores.** Habits aren't just personal development — include household chores, especially infrequent ones where a reminder is essential (e.g. descaling the washing machine every 3 months, changing pillowcases every 2 weeks, cleaning windows every 4 months, vacuuming behind furniture monthly).
${freqRules}

**Events.** Include a few calendar events around today — a mix of timed events (date, start/end times, timezone; add end_date when one runs past midnight, e.g. a party 22:00 to 02:00 next day) and full-day events (start/end dates, e.g. a weekend trip). Give each a short note.

**Flashcards.** Generate smart, educational flashcards tailored to my interests or knowledge areas. Each card: one precise question → one concise factual answer (1–2 sentences). Avoid trivially obvious questions. Vary the decks (e.g. general knowledge, vocabulary, history, science, professional topics). For non-English terms or cultural topics, keep question and answer in the relevant language.

**Texts.** Include 1–2 short texts to memorise (instead of 3–5): a public-domain poem or speech, or an original passage, 8–16 lines, with real line breaks in "content", in its own deck, tailored to my tastes. Plain text only — no markup, no stage directions.

**PAO grid.** Include one PAO (Person-Action-Object) number grid with 8–12 filled cells only (instead of 3–5) — the demo shows the shape; choosing the hundred people is the user's own work, so never fill all 100. Each entry: a unique "number" from 0 to 99, a "person", a vivid "action" and an "object", all distinct across the grid. The letter code gives one letter per digit, 0 first: the default is OABCDESGHN, so 49 asks for the initials DN and 53 for EC, and the person's first- and last-name initials must match their number. Omit "code" to use the default, or give your own code of exactly 10 letters and follow it for every person. Invent the people or pick famous ones I would know — never claim they are my real list. No scores or review dates: the app adds sample training state itself.

Return the JSON in a \`\`\`json fenced code block and nothing else.

${schema}`,

    fr: `J'essaie DeLaClaw, une application de gestion de vie personnelle (https://github.com/AntGro/DeLaClaw). Génère des données de démo personnalisées pour que je puisse voir l'application avec du contenu pertinent pour ma vie.

**Personnalise pour moi.** Utilise ce que tu sais sur moi — âge, genre, ville, métier, formation, loisirs, centres d'intérêt — pour façonner le contenu. Si tu ne sais pas, fais une hypothèse cohérente (choisis une ville, un métier, quelques hobbies) et génère des données qui collent à ce profil.

Génère 3 à 5 éléments par catégorie. Utilise la date du jour (${today}) comme référence. Les IDs et timestamps sont auto-générés — ne les inclus pas. Pour les list_items, mets le nom de la liste dans "list_name".

**Sections.** Les buckets peuvent être regroupés en sections imbriquées. Pour les TODOs et les Habitudes, écris une catégorie sous forme de chemin pour l'imbriquer, ex. « Lecture > Fiction » : inclus une section contenant deux buckets, plus un bucket imbriqué à deux niveaux, ex. « Lecture > Non-fiction > Histoire ». Pour les Listes, ajoute une liste avec "kind": "section" et mets "parent" à ce nom de section pour deux autres listes ; les éléments vont toujours dans une liste bucket, jamais dans une section.

**Habitudes & tâches ménagères.** Les habitudes ne sont pas que du développement personnel — inclus des corvées ménagères, surtout les peu fréquentes où un rappel est indispensable (ex. détartrer le lave-linge tous les 3 mois, changer les taies d'oreiller toutes les 2 semaines, nettoyer les vitres tous les 4 mois, aspirer derrière les meubles tous les mois).
${freqRules}

**Événements.** Inclus quelques événements du calendrier autour d'aujourd'hui — un mélange d'événements avec heure (date, heures de début/fin, fuseau horaire ; ajoute end_date quand l'un d'eux passe minuit, ex. une soirée 22:00 à 02:00 le lendemain) et d'événements à la journée (dates de début/fin, ex. un week-end). Donne à chacun une courte note.

**Flashcards.** Génère des flashcards éducatives et adaptées à mes centres d'intérêt. Chaque carte : une question précise → une réponse factuelle concise (1–2 phrases). Évite les questions triviales. Varie les decks (culture générale, vocabulaire, histoire, sciences, sujets professionnels). Pour les termes ou sujets culturels français, garde question et réponse en français.

**Textes.** Inclus 1 à 2 textes courts à mémoriser (au lieu de 3 à 5) : un poème ou un discours du domaine public, ou un passage original, de 8 à 16 lignes, avec de vrais retours à la ligne dans "content", dans leur propre deck, selon mes goûts. Texte brut uniquement — pas de balisage, pas de didascalies.

**Grille PAO.** Inclus une grille PAO (Personne-Action-Objet) avec 8 à 12 cellules remplies seulement (au lieu de 3 à 5) — la démo montre la forme ; choisir les cent personnes est le travail de l'utilisateur, ne remplis donc jamais les 100. Chaque entrée : un "number" unique de 0 à 99, une "person", une "action" visuelle et un "object", tous distincts dans la grille. Le code de lettres donne une lettre par chiffre, 0 en premier : le défaut est OABCDESGHN, donc 49 demande les initiales DN et 53 les initiales EC, et les initiales du prénom et du nom de la personne doivent correspondre à son numéro. Omets "code" pour le défaut, ou donne ton propre code d'exactement 10 lettres et suis-le pour chaque personne. Invente les personnes ou choisis des gens célèbres que je connaîtrais — ne prétends jamais que c'est ma vraie liste. Ni scores ni dates de révision : l'application ajoute elle-même un état d'entraînement d'exemple.

Renvoie le JSON dans un bloc de code \`\`\`json, et rien d'autre.

${schema}`,

    es: `Estoy probando DeLaClaw, una app de gestión de vida personal (https://github.com/AntGro/DeLaClaw). Genera datos de demo personalizados para que pueda ver la app con contenido relevante para mi vida.

**Personaliza para mí.** Usa lo que sepas sobre mí — edad, género, ciudad, profesión, formación, hobbies, intereses — para dar forma al contenido. Si no lo sabes, haz una suposición coherente (elige una ciudad, una profesión, algunos hobbies) y genera datos que encajen con ese perfil.

Genera 3–5 elementos por categoría. Usa la fecha de hoy (${today}) como referencia. Los IDs y timestamps se generan automáticamente — no los incluyas. Para list_items, pon el nombre de la lista en "list_name".

**Secciones.** Los buckets pueden agruparse en secciones anidadas. Para TODOs y Hábitos, escribe una categoría como ruta para anidarla, ej. «Lectura > Ficción»: incluye una sección con dos buckets, más un bucket anidado a dos niveles, ej. «Lectura > No ficción > Historia». Para Listas, añade una lista con "kind": "section" y pon "parent" con el nombre de esa sección en otras dos listas; los elementos van siempre a una lista bucket, nunca a una sección.

**Hábitos y tareas del hogar.** Los hábitos no son solo desarrollo personal — incluye tareas domésticas, especialmente las poco frecuentes donde un recordatorio es esencial (ej. descalcificar la lavadora cada 3 meses, cambiar fundas de almohada cada 2 semanas, limpiar ventanas cada 4 meses, aspirar detrás de los muebles mensualmente).
${freqRules}

**Eventos.** Incluye algunos eventos del calendario alrededor de hoy — una mezcla de eventos con hora (fecha, horas de inicio/fin, zona horaria; añade end_date cuando uno pase de medianoche, ej. una fiesta de 22:00 a 02:00 del día siguiente) y eventos de día completo (fechas de inicio/fin, ej. un fin de semana). Dale a cada uno una nota corta.

**Flashcards.** Genera flashcards educativas adaptadas a mis intereses o áreas de conocimiento. Cada tarjeta: una pregunta precisa → una respuesta factual concisa (1–2 frases). Evita preguntas triviales. Varía los mazos (cultura general, vocabulario, historia, ciencia, temas profesionales). Para términos o temas culturales en español, mantén pregunta y respuesta en español.

**Textos.** Incluye 1–2 textos cortos para memorizar (en lugar de 3–5): un poema o discurso de dominio público, o un pasaje original, de 8–16 líneas, con saltos de línea reales en "content", en su propio mazo, según mis gustos. Solo texto plano — sin marcado, sin acotaciones.

**Cuadrícula PAO.** Incluye una cuadrícula PAO (Persona-Acción-Objeto) con solo 8–12 celdas rellenas (en lugar de 3–5) — la demo muestra la forma; elegir a las cien personas es trabajo del usuario, así que nunca rellenes las 100. Cada entrada: un "number" único de 0 a 99, una "person", una "action" vívida y un "object", todos distintos en la cuadrícula. El código de letras da una letra por dígito, el 0 primero: el predeterminado es OABCDESGHN, así que 49 pide las iniciales DN y 53 las EC, y las iniciales del nombre y el apellido de la persona deben coincidir con su número. Omite "code" para usar el predeterminado, o da tu propio código de exactamente 10 letras y síguelo para cada persona. Inventa a las personas o elige gente famosa que yo conocería — nunca afirmes que es mi lista real. Sin puntuaciones ni fechas de repaso: la app añade ella misma un estado de entrenamiento de ejemplo.

Devuelve el JSON en un bloque de código \`\`\`json, y nada más.

${schema}`,
  };

  return prompts[lang] || prompts.en;
}

// ── JSON parsing (lenient) ────────────────────────────────────────

function parseCustomJSON(raw) {
  let cleaned = raw.trim();
  // Strip markdown code fences
  cleaned = cleaned.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?\s*```\s*$/i, '');
  cleaned = cleaned.trim();
  const data = JSON.parse(cleaned);
  // Validate: must be an object with at least one recognised key
  const validKeys = ['todos', 'habits', 'flashcards', 'texts', 'pao', 'birthdays', 'events', 'lists', 'list_items'];
  const found = Object.keys(data).filter(k => validKeys.includes(k));
  if (found.length === 0) throw new Error('No recognised data tables found');
  return data;
}

// ── Normalise custom LLM data (fill missing fields) ─────────────

function normalizeCustomData(data) {
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  let seq = 0;
  const gid = (prefix) => `custom-${prefix}-${String(++seq).padStart(3, '0')}`;

  function base(row, prefix, idx) {
    if (!row.id) row.id = gid(prefix);
    if (!row.created_at) row.created_at = now;
    if (!row.updated_at) row.updated_at = now;
    if (row.sort_order == null) row.sort_order = idx;
    return row;
  }

  if (data.todos) {
    data.todos = data.todos.map((r, i) => {
      base(r, 'todo', i);
      if (r.done == null) r.done = false;
      if (!r.priority) r.priority = 'medium';
      if (!r.category) r.category = 'General';
      return r;
    });
  }

  if (data.habits) {
    data.habits = data.habits.map((r, i) => {
      base(r, 'habit', i);
      if (r.is_draft == null) r.is_draft = false;
      if (r.frequency_rule) r.frequency_rule = normalizeFrequencyRule(r.frequency_rule);
      if (!r.next_due) {
        const computed = isStructuredRule(r.frequency_rule) ? computeNextDue(r.frequency_rule, null) : null;
        r.next_due = computed || (today + 'T00:00:00+00:00');
      }
      if (!r.category) r.category = 'General';
      if (!r.frequency_rule) r.frequency_rule = 'daily';
      return r;
    });
  }

  if (data.flashcards) {
    data.flashcards = data.flashcards.map((r, i) => {
      base(r, 'fc', i);
      if (!r.status) r.status = 'new';
      if (!r.deck) r.deck = 'General';
      if (r.next_review === undefined) r.next_review = null;
      return r;
    });
  }

  if (data.birthdays) {
    data.birthdays = data.birthdays.map((r, i) => {
      base(r, 'bd', i);
      if (r.note == null) r.note = '';
      if (r.avatar_url === undefined) r.avatar_url = null;
      return r;
    });
  }

  if (data.events) {
    data.events = data.events.map((r, i) => {
      base(r, 'ev', i);
      if (r.note == null) r.note = null;
      // Full-day events carry a date range; timed events carry a date
      // plus start/end times in a timezone (converted to UTC instants).
      if (r.all_day == null) r.all_day = (r.start_date || r.end_date || r.date) && !r.start_time ? 1 : 0;
      r.all_day = r.all_day ? 1 : 0;
      if (r.all_day) {
        if (!r.start_date && r.date) r.start_date = r.date;
        if (!r.end_date) r.end_date = r.start_date || today;
        if (!r.start_date) r.start_date = r.end_date;
        r.start_ts = null; r.end_ts = null; r.timezone = null;
      } else {
        if (!r.timezone) r.timezone = localTimeZone();
        if (r.date && r.start_time) r.start_ts = wallTimeToInstant(r.date, r.start_time, r.timezone);
        if (r.date && r.end_time) r.end_ts = wallTimeToInstant(r.end_date || r.date, r.end_time, r.timezone);
        // No end_date but the end time sits behind the start: an
        // overnight event, not a broken one — roll it to next day.
        if (r.start_ts && r.end_ts && r.end_ts <= r.start_ts && !r.end_date) {
          r.end_ts = wallTimeToInstant(addDays(r.date, 1), r.end_time, r.timezone);
        }
        // A timed event with no usable times degrades to a full-day
        // event on its date instead of vanishing from the calendar.
        if (!r.start_ts || !r.end_ts || r.end_ts <= r.start_ts) {
          r.all_day = 1;
          r.start_date = r.date || today;
          r.end_date = r.start_date;
          r.start_ts = null; r.end_ts = null; r.timezone = null;
        } else {
          r.start_date = null; r.end_date = null;
        }
      }
      delete r.date; delete r.start_time; delete r.end_time;
      return r;
    });
  }

  // Build list name → ID map
  const listNameToId = {};
  if (data.lists) {
    data.lists = data.lists.map((r, i) => {
      base(r, 'list', i);
      if (!r.icon) r.icon = 'list';
      if (r.archived == null) r.archived = 0;
      if (!r.color) r.color = '#6366f1';
      listNameToId[r.name] = r.id;
      return r;
    });
    // Nested sections: a row may name its parent list. Sections group
    // buckets (two levels via chained parents); items never target them.
    for (const r of data.lists) {
      if (r.kind !== 'section') r.kind = 'bucket';
      r.parent_id = (r.parent && r.parent !== r.name && listNameToId[r.parent]) ? listNameToId[r.parent] : null;
      delete r.parent;
    }
  }

  if (data.list_items) {
    data.list_items = data.list_items.map((r, i) => {
      base(r, 'li', i);
      if (r.checked == null) r.checked = 0;
      // Attachments: keep name+url entries, fill the record fields the
      // renderer requires (drive_file_id, size — 0 when unknown).
      if (Array.isArray(r.attachments)) {
        r.attachments = r.attachments
          .filter(a => a && typeof a.name === 'string' && typeof a.url === 'string')
          .map(a => ({
            drive_file_id: a.drive_file_id || gid('att'),
            name: a.name,
            size: Number.isFinite(a.size) && a.size >= 0 ? a.size : 0,
            url: a.url,
          }));
        if (!r.attachments.length) delete r.attachments;
      }
      // Resolve list_name → list_id
      if (r.list_name && !r.list_id) {
        r.list_id = listNameToId[r.list_name] || null;
        delete r.list_name;
      }
      // Also resolve list_id if it matches a list name
      if (r.list_id && listNameToId[r.list_id]) {
        r.list_id = listNameToId[r.list_id];
      }
      return r;
    });
  }

  // Texts: plain texts only, as the prompt asks — a scene needs the
  // block format the app's own import teaches, and a half-formed one
  // would render as a broken deck, so focus_role never rides in here.
  // Chunk progress is not synthesized: the Memory load's delta
  // auto-repair inserts blank rows for the real chunking, exactly as
  // it does for a text created any other way, so a custom demo text
  // starts new rather than pretending to a review history.
  if (data.texts != null && !Array.isArray(data.texts)) data.texts = [];
  if (Array.isArray(data.texts)) {
    data.texts = data.texts
      .filter(r => r && typeof r.content === 'string' && r.content.trim())
      .map((r, i) => {
        base(r, 'text', i);
        if (typeof r.title !== 'string' || !r.title.trim()) {
          r.title = r.content.trim().split('\n')[0].trim().slice(0, 80);
        } else r.title = r.title.trim();
        r.deck = (typeof r.deck === 'string' && r.deck.trim()) ? r.deck.trim() : 'Texts';
        r.author = (typeof r.author === 'string' && r.author.trim()) ? r.author.trim() : null;
        const clampInt = (v, lo, hi, fallback) => {
          const n = Number(v);
          return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fallback;
        };
        r.blocks_per_chunk = clampInt(r.blocks_per_chunk, 1, 20, 4);
        r.context_blocks = clampInt(r.context_blocks, 0, 10, 1);
        delete r.focus_role;
        return r;
      });
  }

  // PAO grids: the prompt's friendly shape (one grid, its code, its
  // entries) becomes the real rows — an explicit flashcard_decks row
  // (main.js keeps explicit demo deck rows when it derives the rest
  // from item deck strings), one pao_entries row per filled number,
  // and synthesized pao_stats. Validation is the demo's lenient kind,
  // like the events above: a bad entry drops out instead of failing
  // the whole paste, a code that is not ten letters falls back to the
  // default (null), and a repeated number keeps the last entry, the
  // PAO import's own rule. Stats are invented here, never asked of
  // the LLM: the first cells carry the generic demo's mixed language
  // (mastered, on track, due beside on track, one pulled forward) so
  // the split dots and the Train pill show something, the rest stay
  // new. Only filled roles get reflexes.
  if (data.pao != null) {
    const grids = Array.isArray(data.pao) ? data.pao : [data.pao];
    delete data.pao;
    const dayOff = (n) => new Date(Date.parse(now) + n * 86400000).toISOString();
    // [stability, last-review offset, next-review offset, latency ms]
    const MASTERED = [30, -9, 21, 1100], OK = [6, -2, 4, 2400],
      DUE = [2, -3, -1, 5200], PULLED = [0, null, -1, null];
    // Per entry index: role -> [forward, reverse] states (absent = new).
    const statPlan = [
      { person: [MASTERED, MASTERED], action: [MASTERED, MASTERED], object: [MASTERED, MASTERED] },
      { person: [OK, OK], action: [DUE, OK] },
      { person: [MASTERED, OK], action: [OK, OK], object: [DUE, OK] },
      { person: [OK, OK], object: [MASTERED, MASTERED] },
      { person: [PULLED, null] },
      { person: [OK, OK], action: [MASTERED, MASTERED] },
    ];
    // A grid name colliding with a card/text deck (or an earlier grid)
    // would leave two same-named siblings in the nav; keep them apart.
    const takenNames = new Set([...(data.flashcards || []), ...(data.texts || [])]
      .map(r => String(r.deck || '').split('>').pop().trim().toLowerCase()).filter(Boolean));
    let gridIdx = 0;
    for (const grid of grids) {
      if (!grid || typeof grid !== 'object') continue;
      const byNumber = new Map();
      for (const e of (Array.isArray(grid.entries) ? grid.entries : [])) {
        if (!e || typeof e !== 'object') continue;
        const number = (typeof e.number === 'string' && /^\d+$/.test(e.number.trim()))
          ? Number(e.number.trim()) : e.number;
        if (!Number.isInteger(number) || number < 0 || number > 99) continue;
        const person = typeof e.person === 'string' ? e.person.trim() : '';
        if (!person) continue;
        byNumber.set(number, {
          number, person,
          action: typeof e.action === 'string' ? e.action.trim() : '',
          object: typeof e.object === 'string' ? e.object.trim() : '',
        }); // last entry wins
      }
      if (!byNumber.size) continue; // an empty grid shows nothing
      let name = (typeof grid.name === 'string' && grid.name.trim()) ? grid.name.trim() : 'PAO';
      if (takenNames.has(name.toLowerCase())) {
        let n = 2;
        while (takenNames.has(`${name} ${n}`.toLowerCase())) n++;
        name = `${name} ${n}`;
      }
      takenNames.add(name.toLowerCase());
      const deckId = gid('pao-deck');
      (data.flashcard_decks ||= []).push({
        id: deckId, name, shortname: 'PAO',
        color: /^#[0-9a-fA-F]{6}$/.test(grid.color || '') ? grid.color : '#14b8a6',
        sort_order: 90 + gridIdx++, is_protected: false, kind: 'bucket', parent_id: null,
        deck_type: 'pao', pao_code: parsePaoCode(grid.code ?? grid.pao_code),
        created_at: now, updated_at: now,
      });
      const entries = [...byNumber.values()].sort((a, b) => a.number - b.number);
      entries.forEach((e, i) => {
        const entryId = gid('pao');
        (data.pao_entries ||= []).push({
          id: entryId, deck_id: deckId, ...e, created_at: now, updated_at: now,
        });
        for (const [role, states] of Object.entries(statPlan[i] || {})) {
          if (!e[role]) continue;
          states.forEach((st, dirIdx) => {
            if (!st) return;
            const [stability, lastOff, nextOff, ms] = st;
            (data.pao_stats ||= []).push({
              id: gid('pao-stat'), entry_id: entryId,
              direction: dirIdx === 0 ? `number_${role}` : `${role}_number`,
              wording: e[role], // stamped like a real write, never legacy
              stability, difficulty: 5,
              last_review: lastOff === null ? null : dayOff(lastOff),
              next_review: dayOff(nextOff),
              review_count: lastOff === null ? 0 : 6, relearning: 0,
              last_latency_ms: ms,
              recent_latencies: ms ? JSON.stringify([ms + 900, ms + 400, ms]) : null,
              created_at: now, updated_at: now,
            });
          });
        }
      });
    }
  }

  return data;
}

// ── Escape helper (avoids HTML entity literals in source) ─────────

export function escHtml(s) {
  const el = document.createElement('span');
  el.textContent = s;
  return el.innerHTML;
}

// ── Hydrate data-icon spans within a root element ────────────────

function hydrateIconsIn(root) {
  root.querySelectorAll('[data-icon]').forEach(span => {
    const name = span.dataset.icon;
    const size = parseInt(span.dataset.size || '16');
    span.outerHTML = lucideIcon(name, size);
  });
}

// ── Main export ──────────────────────────────────────────────────

/**
 * Shows a modal letting the user choose between generic demo data
 * or personalised data via LLM prompt.
 * Returns a Promise that resolves with:
 *   { type: 'generic' }  or  { type: 'custom', data: {...} }
 */
export function showDemoChooser(lang) {
  return new Promise((resolve) => {
    // Create overlay
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay visible';
    overlay.id = 'demoChooserOverlay';

    const prompt = buildPrompt(lang);
    const serviceButtons = llmServiceButtons();

    overlay.innerHTML = `
      <div class="dc-container">
        <div class="dc-header">
          <h2>${t('demo_chooser.title')}</h2>
          <p class="dc-subtitle">${t('demo_chooser.subtitle')}</p>
        </div>

        <div class="dc-options" id="dcOptions">
          <button class="dc-card dc-card-recommended" id="dcCustomCard">
            <span class="dc-badge">${t('demo_chooser.recommended')}</span>
            <div class="dc-card-icon">${lucideIcon('sparkles', 28)}</div>
            <div class="dc-card-title">${t('demo_chooser.custom_title')}</div>
            <div class="dc-card-desc">${t('demo_chooser.custom_desc')}</div>
          </button>
          <button class="dc-card" id="dcGenericCard">
            <div class="dc-card-icon">${lucideIcon('list', 28)}</div>
            <div class="dc-card-title">${t('demo_chooser.generic_title')}</div>
            <div class="dc-card-desc">${t('demo_chooser.generic_desc')}</div>
          </button>
        </div>

        <div class="dc-custom-flow" id="dcCustomFlow" style="display:none">
          <div class="dc-step">
            <div class="dc-step-header">
              <span class="dc-step-num">1</span>
              <span>${t('demo_chooser.step1_title')}</span>
            </div>
            <div class="dc-prompt-box">
              <pre class="dc-prompt-text" id="dcPromptText"></pre>
              <button class="dc-copy-btn" id="dcCopyBtn">
                <span class="dc-copy-icon">${lucideIcon('copy', 15)}</span>
                <span id="dcCopyLabel">${t('demo_chooser.copy')}</span>
              </button>
            </div>
          </div>

          <div class="dc-step">
            <div class="dc-step-header">
              <span class="dc-step-num">2</span>
              <span>${t('demo_chooser.step2_title')}</span>
            </div>
            <div class="dc-llm-links">${serviceButtons}</div>
          </div>

          <div class="dc-step">
            <div class="dc-step-header">
              <span class="dc-step-num">3</span>
              <span>${t('demo_chooser.step3_title')}</span>
            </div>
            <textarea class="dc-paste-area" id="dcPasteArea" rows="8" placeholder="${escHtml(t('demo_chooser.paste_placeholder'))}"></textarea>
            <div class="dc-error" id="dcError" style="display:none"></div>
            <div class="dc-flow-actions">
              <button class="dc-btn-secondary" id="dcBackBtn">${t('demo_chooser.back')}</button>
              <button class="dc-btn-primary" id="dcLoadBtn" disabled>
                ${lucideIcon('check', 15)}
                ${t('demo_chooser.load')}
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    // Set prompt text via textContent to avoid entity issues
    const promptPre = overlay.querySelector('#dcPromptText');
    promptPre.textContent = prompt;

    document.body.appendChild(overlay);

    // ── Wire up events ──

    const genericCard = overlay.querySelector('#dcGenericCard');
    const customCard = overlay.querySelector('#dcCustomCard');
    const optionsDiv = overlay.querySelector('#dcOptions');
    const customFlow = overlay.querySelector('#dcCustomFlow');
    const copyBtn = overlay.querySelector('#dcCopyBtn');
    const copyLabel = overlay.querySelector('#dcCopyLabel');
    const copyIcon = overlay.querySelector('.dc-copy-icon');
    const pasteArea = overlay.querySelector('#dcPasteArea');
    const loadBtn = overlay.querySelector('#dcLoadBtn');
    const backBtn = overlay.querySelector('#dcBackBtn');
    const errorDiv = overlay.querySelector('#dcError');

    function cleanup() {
      overlay.remove();
    }

    // Dismiss modal by clicking outside the container
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        cleanup();
        resolve({ type: 'cancelled' });
      }
    });

    genericCard.addEventListener('click', () => {
      cleanup();
      resolve({ type: 'generic' });
    });

    customCard.addEventListener('click', () => {
      optionsDiv.style.display = 'none';
      customFlow.style.display = 'block';
      const subtitle = overlay.querySelector('.dc-subtitle');
      if (subtitle) subtitle.style.display = 'none';
    });

    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(prompt);
        copyLabel.textContent = t('common.copied');
        copyIcon.innerHTML = lucideIcon('clipboard-check', 15);
        setTimeout(() => {
          copyLabel.textContent = t('demo_chooser.copy');
          copyIcon.innerHTML = lucideIcon('copy', 15);
        }, 2000);
      } catch {
        // Fallback: select text
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(promptPre);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    });

    pasteArea.addEventListener('input', () => {
      loadBtn.disabled = !pasteArea.value.trim();
      errorDiv.style.display = 'none';
    });

    backBtn.addEventListener('click', () => {
      customFlow.style.display = 'none';
      optionsDiv.style.display = '';
      const subtitle = overlay.querySelector('.dc-subtitle');
      if (subtitle) subtitle.style.display = '';
      errorDiv.style.display = 'none';
      pasteArea.value = '';
      loadBtn.disabled = true;
    });

    loadBtn.addEventListener('click', () => {
      try {
        const data = parseCustomJSON(pasteArea.value);
        normalizeCustomData(data);
        cleanup();
        resolve({ type: 'custom', data });
      } catch (e) {
        errorDiv.textContent = t('demo_chooser.parse_error') + ' ' + e.message;
        errorDiv.style.display = 'block';
      }
    });
  });
}
