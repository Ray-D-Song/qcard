import { zipSync } from 'fflate'
import type { SqlJsStatic } from 'sql.js'

export interface ApkgCardInput {
  id: string
  cardType: 'basic' | 'cloze'
  front: string
  back: string
  tags: string[]
}

export interface ApkgMediaInput {
  filename: string
  bytes: Uint8Array
}

const ANKI_FIELD_SEPARATOR = '\x1f'

function stripHtmlForChecksum(input: string): string {
  return input
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .trim()
}

async function computeAnkiChecksum(firstField: string): Promise<number> {
  const clean = stripHtmlForChecksum(firstField)
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(clean))
  const view = new DataView(digest)
  return view.getUint32(0, false)
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>')
}

function formatAnkiFieldHtml(text: string): string {
  const tokens: string[] = []
  const withPlaceholders = text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_full, alt: string, src: string) => {
    const idx = tokens.length
    const safeSrc = src.replace(/"/g, '&quot;')
    const safeAlt = alt.replace(/"/g, '&quot;')
    tokens.push(`<img src="${safeSrc}" alt="${safeAlt}">`)
    return `@@QCARD_IMG_${idx}@@`
  })
  let html = escapeHtml(withPlaceholders)
  for (let i = 0; i < tokens.length; i++) {
    html = html.replace(`@@QCARD_IMG_${i}@@`, tokens[i]!)
  }
  return html
}

function makeGuid(seed: string, index: number): string {
  const clean = seed.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6)
  return `qc${index.toString(36)}${clean}`.slice(0, 10).padEnd(10, '0')
}

export async function buildApkgBinary(options: {
  sqlJs: SqlJsStatic
  deckName: string
  cards: ApkgCardInput[]
  mediaFiles?: ApkgMediaInput[]
}): Promise<Uint8Array> {
  const db = new options.sqlJs.Database()

  db.run(`
    CREATE TABLE col (
      id integer primary key,
      crt integer not null,
      mod integer not null,
      scm integer not null,
      ver integer not null,
      dty integer not null,
      usn integer not null,
      ls integer not null,
      conf text not null,
      models text not null,
      decks text not null,
      dconf text not null,
      tags text not null
    );
    CREATE TABLE notes (
      id integer primary key,
      guid text not null,
      mid integer not null,
      mod integer not null,
      usn integer not null,
      tags text not null,
      flds text not null,
      sfld text not null,
      csum integer not null,
      flags integer not null,
      data text not null
    );
    CREATE TABLE cards (
      id integer primary key,
      nid integer not null,
      did integer not null,
      ord integer not null,
      mod integer not null,
      usn integer not null,
      type integer not null,
      queue integer not null,
      due integer not null,
      ivl integer not null,
      factor integer not null,
      reps integer not null,
      lapses integer not null,
      left integer not null,
      odue integer not null,
      odid integer not null,
      flags integer not null,
      data text not null
    );
    CREATE TABLE revlog (
      id integer primary key,
      cid integer not null,
      usn integer not null,
      ease integer not null,
      ivl integer not null,
      lastIvl integer not null,
      factor integer not null,
      time integer not null,
      type integer not null
    );
    CREATE TABLE graves (
      usn integer not null,
      oid integer not null,
      type integer not null
    );
  `)

  const nowMs = Date.now()
  const nowSec = Math.floor(nowMs / 1000)
  const deckId = nowMs + 10
  const basicModelId = nowMs + 20
  const clozeModelId = nowMs + 30

  const cardCss = `.card { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 18px; line-height: 1.6; text-align: left; color: #18181b; background: #ffffff; padding: 20px; } .cloze { font-weight: 700; color: #2563eb; }`

  const models = {
    [String(basicModelId)]: {
      id: basicModelId,
      name: 'QCard Basic',
      type: 0,
      mod: nowSec,
      usn: -1,
      sortf: 0,
      did: deckId,
      tmpls: [
        {
          name: 'Card 1',
          ord: 0,
          qfmt: '{{Front}}',
          afmt: '{{FrontSide}}<hr id=answer>{{Back}}',
          bqfmt: '',
          bafmt: '',
          did: null,
        },
      ],
      flds: [
        { name: 'Front', ord: 0, sticky: false, rtl: false, font: 'Arial', size: 18, media: [] },
        { name: 'Back', ord: 1, sticky: false, rtl: false, font: 'Arial', size: 18, media: [] },
      ],
      css: cardCss,
      latexPre: '',
      latexPost: '',
      req: [[0, 'any', [0]]],
      tags: [],
      vers: [],
    },
    [String(clozeModelId)]: {
      id: clozeModelId,
      name: 'QCard Cloze',
      type: 1,
      mod: nowSec,
      usn: -1,
      sortf: 0,
      did: deckId,
      tmpls: [
        {
          name: 'Cloze',
          ord: 0,
          qfmt: '{{cloze:Text}}',
          afmt: '{{cloze:Text}}<br><hr id=answer>{{Extra}}',
          bqfmt: '',
          bafmt: '',
          did: null,
        },
      ],
      flds: [
        { name: 'Text', ord: 0, sticky: false, rtl: false, font: 'Arial', size: 18, media: [] },
        { name: 'Extra', ord: 1, sticky: false, rtl: false, font: 'Arial', size: 16, media: [] },
      ],
      css: cardCss,
      latexPre: '',
      latexPost: '',
      req: [[0, 'any', [0]]],
      tags: [],
      vers: [],
    },
  }

  const decks = {
    '1': {
      id: 1,
      name: 'Default',
      mod: nowSec,
      usn: 0,
      lrnToday: [0, 0],
      revToday: [0, 0],
      newToday: [0, 0],
      timeToday: [0, 0],
      collapsed: false,
      browserCollapsed: false,
      desc: '',
      dyn: 0,
      conf: 1,
      extendNew: 0,
      extendRev: 0,
    },
    [String(deckId)]: {
      id: deckId,
      name: options.deckName,
      mod: nowSec,
      usn: -1,
      lrnToday: [0, 0],
      revToday: [0, 0],
      newToday: [0, 0],
      timeToday: [0, 0],
      collapsed: false,
      browserCollapsed: false,
      desc: 'Exported from QCard',
      dyn: 0,
      conf: 1,
      extendNew: 0,
      extendRev: 0,
    },
  }

  const conf = {
    nextPos: options.cards.length + 1,
    estTimes: true,
    activeDecks: [deckId],
    sortType: 'noteFld',
    timeLim: 0,
    sortBackwards: false,
    addToCur: true,
    curDeck: deckId,
    newBury: true,
    newSpread: 0,
    dueCounts: true,
    curModel: String(basicModelId),
    collapseTime: 1200,
  }

  const dconf = {
    '1': {
      id: 1,
      name: 'Default',
      replayq: true,
      lapse: { leechFails: 8, minInt: 1, delays: [10], leechAction: 0, mult: 0 },
      rev: { perDay: 200, fuzz: 0.05, ivlFct: 1, maxIvl: 36500, ease4: 1.3, bury: false, minSpace: 1 },
      timer: 0,
      maxTaken: 60,
      usn: 0,
      new: { perDay: 20, delays: [1, 10], separate: true, ints: [1, 4, 7], initialFactor: 2500, bury: false, order: 1 },
      mod: 0,
      autoplay: true,
    },
  }

  db.run(
    `INSERT INTO col (id, crt, mod, scm, ver, dty, usn, ls, conf, models, decks, dconf, tags)
     VALUES (1, ?, ?, ?, 11, 0, -1, 0, ?, ?, ?, ?, '{}')`,
    [nowSec, nowMs, nowMs, JSON.stringify(conf), JSON.stringify(models), JSON.stringify(decks), JSON.stringify(dconf)]
  )

  const noteStmt = db.prepare(
    `INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data)
     VALUES (?, ?, ?, ?, -1, ?, ?, ?, ?, 0, '')`
  )
  const cardStmt = db.prepare(
    `INSERT INTO cards (id, nid, did, ord, mod, usn, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags, data)
     VALUES (?, ?, ?, 0, ?, -1, 0, 0, ?, 0, 2500, 0, 0, 0, 0, 0, 0, '')`
  )

  for (let i = 0; i < options.cards.length; i++) {
    const item = options.cards[i]!
    const noteId = nowMs + 1000 + i * 2
    const cardId = noteId + 1
    const modelId = item.cardType === 'cloze' ? clozeModelId : basicModelId
    const frontHtml = formatAnkiFieldHtml(item.front)
    const backHtml = formatAnkiFieldHtml(item.back)
    const flds = `${frontHtml}${ANKI_FIELD_SEPARATOR}${backHtml}`
    const sfld = stripHtmlForChecksum(item.front)
    const csum = await computeAnkiChecksum(item.front)
    const tagStr =
      item.tags.length > 0
        ? ` ${item.tags.map((t) => t.replace(/\s+/g, '_')).join(' ')} `
        : ''

    noteStmt.run([noteId, makeGuid(item.id, i), modelId, nowSec, tagStr, flds, sfld, csum])
    cardStmt.run([cardId, noteId, deckId, nowSec, i + 1])
  }

  noteStmt.free()
  cardStmt.free()

  const sqliteBytes = db.export()
  db.close()

  const mediaMap: Record<string, string> = {}
  const zipEntries: Record<string, Uint8Array> = {
    'collection.anki2': sqliteBytes,
  }

  const mediaFiles = options.mediaFiles ?? []
  for (let i = 0; i < mediaFiles.length; i++) {
    const file = mediaFiles[i]!
    const idxKey = String(i)
    mediaMap[idxKey] = file.filename
    zipEntries[idxKey] = file.bytes
  }
  zipEntries.media = new TextEncoder().encode(JSON.stringify(mediaMap))

  return zipSync(zipEntries, { level: 6 })
}
