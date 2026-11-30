// ---------------------------------------------------------------------------
// การ์ด Flex "สรุปทีมซ่อมบำรุง" ที่ maintenance-repair-service ส่งมา
// (routing key maintenance.line.notification, category = maintenance_team_summary)
//
// ที่มา: หน้าเว็บ Maintenance > การตั้งค่า > การแจ้งเตือน LINE ตั้งได้ว่าจะส่งสรุปทีมกี่โมง (ค่าเริ่มต้น 08:00)
// และส่งเข้ากลุ่ม/ผู้ใช้ไหน ฝั่ง repair-service เป็นเจ้าของเวลา เนื้อหา และปลายทาง ถึงเวลาจะ publish
// สรุปหนึ่งชิ้นต่อหนึ่งปลายทาง consumer (maintenanceEvents.ts) รับมาทำการ์ดนี้
//
// เนื้อหา = ตัวเลขชุดเดียวกับหน้าเว็บ "ทีมซ่อมบำรุง": คะแนนเฉลี่ยทีม, งานที่ได้รับมอบหมาย,
// งานค้างดำเนินการ, งานเสร็จสิ้น, งานที่ได้รับคะแนน และอันดับช่าง
//
// ดีไซน์: หัวการ์ดไล่สีคราม-ม่วง, การ์ดตัวเลข 4 ช่องไล่สีอ่อนตามโทนของแต่ละสถานะ (เหมือนการ์ดบนหน้าเว็บ)
//   - สีทึบเท่านั้น ห้าม #RRGGBBAA, ไม่มี box ที่ contents ว่าง (ใช้ filler), ไม่ใช้ alignItems/offset
//   - ตัวหนังสือขาวเฉพาะบนพื้นเข้ม ตัวเลขใช้สีเข้มโทนเดียวกับพื้นอ่อน
//   - ตัวอักษรเล็กสุด xs และ wrap ทุก text
//   - อ่านจบใน 3 วินาที: คะแนนทีม -> ตัวเลข 4 ช่อง -> งานค้าง -> อันดับช่าง -> ปุ่ม
// ---------------------------------------------------------------------------

const INK = '#111827'
const MUTED = '#6B7280'
const WHITE = '#FFFFFF'
const TRACK = '#E5E7EB'
const CARD = '#F8FAFC'

const HEAD_START = '#4338CA'
const HEAD_END = '#7C3AED'
const HEAD_SOFT = '#E0E7FF'
const STAR = '#FCD34D'

const AMBER_DEEP = '#B45309'
const AMBER_SOFT = '#FFFBEB'
const AMBER_LINE = '#FDE68A'

/** จำนวนช่างที่แสดงเป็นแถว ที่เหลือสรุปเป็น "และอีก N คน" */
const MAX_SHOWN = 8

export interface TeamSummaryRow {
  name: string
  position: string | null
  score: number
  assigned: number
  pending: number
  completed: number
  rated: number
}

export interface TeamSummary {
  test: boolean
  /** YYYY-MM-DD */
  date: string
  /** HH:mm ของรอบ */
  time: string
  technicians: number
  averageScore: number
  assigned: number
  pending: number
  completed: number
  rated: number
  pendingTechnicians: number
  rows: TeamSummaryRow[]
  webUrl?: string
}

/** อ่านสรุปออกจาก payload; คืน null ถ้าไม่ใช่สรุปทีมซ่อมบำรุง */
export function parseTeamSummary(e: Record<string, unknown>, webUrl: string): TeamSummary | null {
  if (e.category !== 'maintenance_team_summary') return null

  const meta = (e.metadata ?? {}) as Record<string, unknown>
  const num = (v: unknown): number => {
    const n = Number(typeof v === 'string' ? v.trim() : v)
    return Number.isFinite(n) ? n : 0
  }
  const text = (v: unknown): string | null => (v == null || String(v).trim() === '' ? null : String(v).trim())

  let rows: TeamSummaryRow[] = []
  if (typeof meta.rows === 'string' && meta.rows.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(meta.rows)
      if (Array.isArray(parsed)) {
        rows = parsed
          .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
          .map((r) => ({
            name: text(r.name) ?? '-',
            position: text(r.position),
            score: num(r.score),
            assigned: num(r.assigned),
            pending: num(r.pending),
            completed: num(r.completed),
            rated: num(r.rated)
          }))
      }
    } catch {
      // metadata เสีย ไม่ควรทำให้การ์ดหายทั้งใบ — แสดงเฉพาะตัวเลข
      rows = []
    }
  }

  return {
    test: String(meta.test ?? '') === 'true',
    date: text(meta.date) ?? '',
    time: text(meta.time) ?? '',
    technicians: num(meta.technicians),
    averageScore: num(meta.averageScore),
    assigned: num(meta.assigned),
    pending: num(meta.pending),
    completed: num(meta.completed),
    rated: num(meta.rated),
    pendingTechnicians: num(meta.pendingTechnicians),
    rows,
    webUrl: /^https?:\/\/\S+$/.test(webUrl) ? webUrl : undefined
  }
}

function fmt(n: number): string {
  return n.toLocaleString('th-TH', { maximumFractionDigits: 0 })
}

function score(n: number): string {
  return n.toFixed(2)
}

/** 4.84 -> "★★★★★" (ปัดครึ่ง), 0 -> "☆☆☆☆☆" */
function stars(n: number): string {
  const full = Math.max(0, Math.min(5, Math.round(n)))
  return '★'.repeat(full) + '☆'.repeat(5 - full)
}

/** "2026-11-30" -> "30/11/2026" */
function thaiDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso
}

function pct(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0
}

function gradient(start: string, end: string, angle = '135deg') {
  return { type: 'linearGradient', angle, startColor: start, endColor: end }
}

/** แถบสัดส่วน: ราง + ส่วนที่เติม (0% = รางเปล่า) */
function bar(percent: number, fill: string, track: string) {
  const width = Math.max(0, Math.min(100, percent))
  return {
    type: 'box',
    layout: 'horizontal',
    height: '6px',
    backgroundColor: track,
    cornerRadius: '3px',
    contents:
      width > 0
        ? [{ type: 'box', layout: 'vertical', width: `${width}%`, height: '6px', backgroundColor: fill, cornerRadius: '3px', contents: [{ type: 'filler' }] }]
        : [{ type: 'filler' }]
  }
}

interface Tone {
  deep: string
  soft: string
  line: string
  fill: string
  track: string
}

const TONES: Record<'assigned' | 'pending' | 'completed' | 'rated', Tone> = {
  assigned: { deep: '#4338CA', soft: '#EEF2FF', line: '#E0E7FF', fill: '#6366F1', track: '#E0E7FF' },
  pending: { deep: '#B45309', soft: '#FFFBEB', line: '#FDE68A', fill: '#F59E0B', track: '#FEF3C7' },
  completed: { deep: '#047857', soft: '#ECFDF5', line: '#A7F3D0', fill: '#10B981', track: '#D1FAE5' },
  rated: { deep: '#6D28D9', soft: '#F5F3FF', line: '#DDD6FE', fill: '#8B5CF6', track: '#EDE9FE' }
}

/** การ์ดตัวเลขหนึ่งช่อง: ไล่สีอ่อน -> ขาว, ป้าย, ตัวเลขใหญ่, แถบสัดส่วนเทียบงานที่ได้รับมอบหมาย */
function tile(icon: string, label: string, value: number, share: number, tone: Tone) {
  return {
    type: 'box',
    layout: 'vertical',
    flex: 1,
    spacing: 'xs',
    paddingAll: '12px',
    cornerRadius: '14px',
    borderWidth: '1px',
    borderColor: tone.line,
    background: gradient(tone.soft, WHITE),
    contents: [
      { type: 'text', text: `${icon} ${label}`, size: 'xs', weight: 'bold', color: tone.deep, wrap: true },
      {
        type: 'box',
        layout: 'horizontal',
        contents: [
          { type: 'text', text: fmt(value), size: 'xxl', weight: 'bold', color: tone.deep, flex: 1, wrap: true },
          { type: 'text', text: `${share}%`, size: 'xs', color: MUTED, align: 'end', gravity: 'bottom', flex: 0, wrap: true }
        ]
      },
      bar(share, tone.fill, tone.track)
    ]
  }
}

const RANK_COLORS: [string, string][] = [
  ['#F59E0B', '#D97706'], // ทอง
  ['#94A3B8', '#64748B'], // เงิน
  ['#FB923C', '#C2410C'] // ทองแดง
]

/** หนึ่งช่าง: อันดับ + ชื่อ/ตำแหน่ง + คะแนนและงานค้าง/เสร็จชิดขวา */
function techRow(row: TeamSummaryRow, index: number) {
  const [start, end] = RANK_COLORS[index] ?? ['#E0E7FF', '#C7D2FE']
  const top = index < RANK_COLORS.length
  return {
    type: 'box',
    layout: 'horizontal',
    spacing: 'md',
    contents: [
      {
        type: 'box',
        layout: 'vertical',
        width: '26px',
        height: '26px',
        cornerRadius: '13px',
        justifyContent: 'center',
        flex: 0,
        background: gradient(start, end),
        contents: [{ type: 'text', text: String(index + 1), size: 'xs', weight: 'bold', color: top ? WHITE : HEAD_START, align: 'center' }]
      },
      {
        type: 'box',
        layout: 'vertical',
        spacing: 'none',
        flex: 6,
        contents: [
          { type: 'text', text: row.name, size: 'sm', weight: 'bold', color: INK, wrap: true },
          { type: 'text', text: row.position || `ได้รับมอบหมาย ${fmt(row.assigned)} งาน`, size: 'xs', color: MUTED, wrap: true }
        ]
      },
      {
        type: 'box',
        layout: 'vertical',
        spacing: 'none',
        flex: 4,
        contents: [
          {
            type: 'text',
            align: 'end',
            wrap: true,
            contents: [
              { type: 'span', text: '★ ', color: '#F59E0B', size: 'sm' },
              { type: 'span', text: score(row.score), weight: 'bold', color: INK, size: 'sm' }
            ]
          },
          {
            type: 'text',
            align: 'end',
            wrap: true,
            contents: [
              { type: 'span', text: `ค้าง ${fmt(row.pending)}`, size: 'xs', color: row.pending > 0 ? AMBER_DEEP : MUTED, weight: row.pending > 0 ? 'bold' : 'regular' },
              { type: 'span', text: ` · เสร็จ ${fmt(row.completed)}`, size: 'xs', color: MUTED }
            ]
          }
        ]
      }
    ]
  }
}

/**
 * การ์ดสรุปทีมซ่อมบำรุงหนึ่งรอบ
 * โครงการ์ด: หัวไล่สี (คะแนนเฉลี่ยทีม + ดาว + จำนวนช่าง) -> ตัวเลข 4 ช่อง 2x2 -> แถบงานค้าง (ถ้ามี) ->
 * อันดับช่าง (ไม่เกิน MAX_SHOWN + "และอีก N คน") -> ปุ่มเปิดหน้าทีมซ่อมบำรุง
 */
export function buildTeamSummaryCard(d: TeamSummary): unknown {
  const shown = d.rows.slice(0, MAX_SHOWN)
  const rest = d.technicians - shown.length

  const body: unknown[] = [
    {
      type: 'box',
      layout: 'horizontal',
      spacing: 'sm',
      contents: [
        tile('📋', 'ได้รับมอบหมาย', d.assigned, d.assigned > 0 ? 100 : 0, TONES.assigned),
        tile('⏳', 'ค้างดำเนินการ', d.pending, pct(d.pending, d.assigned), TONES.pending)
      ]
    },
    {
      type: 'box',
      layout: 'horizontal',
      spacing: 'sm',
      contents: [
        tile('✅', 'เสร็จสิ้น', d.completed, pct(d.completed, d.assigned), TONES.completed),
        tile('⭐', 'ได้รับคะแนน', d.rated, pct(d.rated, d.assigned), TONES.rated)
      ]
    }
  ]

  if (d.pending > 0) {
    body.push({
      type: 'box',
      layout: 'horizontal',
      spacing: 'sm',
      paddingAll: '10px',
      cornerRadius: '12px',
      borderWidth: '1px',
      borderColor: AMBER_LINE,
      backgroundColor: AMBER_SOFT,
      contents: [
        {
          type: 'text',
          text: `⚠️ งานค้างดำเนินการ ${fmt(d.pending)} งาน${d.pendingTechnicians > 0 ? ` · ช่าง ${fmt(d.pendingTechnicians)} คน` : ''}`,
          size: 'xs',
          weight: 'bold',
          color: AMBER_DEEP,
          wrap: true
        }
      ]
    })
  }

  body.push({ type: 'separator', color: TRACK })
  body.push({ type: 'text', text: '🏆 อันดับช่าง (คะแนนเฉลี่ย)', size: 'xs', weight: 'bold', color: MUTED, wrap: true })

  if (shown.length > 0) {
    body.push({
      type: 'box',
      layout: 'vertical',
      spacing: 'md',
      backgroundColor: CARD,
      cornerRadius: '14px',
      paddingAll: '14px',
      contents: [
        ...shown.map(techRow),
        ...(rest > 0
          ? [
              { type: 'separator', color: TRACK },
              { type: 'text', text: `และอีก ${fmt(rest)} คน — ดูทั้งหมดในระบบ`, size: 'xs', color: MUTED, align: 'center', wrap: true }
            ]
          : [])
      ]
    })
  } else {
    body.push({ type: 'text', text: 'ยังไม่มีงานที่มอบหมายให้ช่าง', size: 'sm', color: INK, align: 'center', wrap: true })
  }

  const footer: unknown[] = []
  if (d.webUrl) {
    footer.push({
      type: 'button',
      style: 'primary',
      color: HEAD_START,
      height: 'sm',
      action: { type: 'uri', label: d.pending > 0 ? 'ดูงานค้างของทีม' : 'เปิดหน้าทีมซ่อมบำรุง', uri: `${d.webUrl}/services/maintenance-team` }
    })
  }
  footer.push({
    type: 'text',
    text: `ข้อมูล ณ ${d.time ? `${d.time} น. ` : ''}${thaiDate(d.date)} · ระบบทีมซ่อมบำรุง`,
    size: 'xs',
    color: MUTED,
    align: 'center',
    wrap: true
  })

  return {
    type: 'bubble',
    size: 'mega',
    header: {
      type: 'box',
      layout: 'vertical',
      paddingAll: '18px',
      spacing: 'sm',
      background: gradient(HEAD_START, HEAD_END),
      contents: [
        {
          type: 'box',
          layout: 'horizontal',
          contents: [
            { type: 'text', text: '🛠️ ทีมซ่อมบำรุง · สรุปประจำวัน', size: 'xs', color: HEAD_SOFT, flex: 1, wrap: true },
            {
              type: 'box',
              layout: 'vertical',
              backgroundColor: WHITE,
              cornerRadius: '14px',
              paddingAll: '4px',
              paddingStart: '10px',
              paddingEnd: '10px',
              flex: 0,
              contents: [{ type: 'text', text: d.test ? 'ทดสอบ' : thaiDate(d.date), size: 'xs', weight: 'bold', color: HEAD_START, align: 'center' }]
            }
          ]
        },
        { type: 'text', text: 'คะแนนเฉลี่ยทีม', size: 'sm', color: HEAD_SOFT, wrap: true },
        {
          type: 'box',
          layout: 'horizontal',
          spacing: 'md',
          contents: [
            { type: 'text', text: score(d.averageScore), size: '3xl', weight: 'bold', color: WHITE, flex: 0 },
            {
              type: 'box',
              layout: 'vertical',
              justifyContent: 'center',
              flex: 1,
              contents: [
                { type: 'text', text: stars(d.averageScore), size: 'lg', color: STAR, wrap: true },
                { type: 'text', text: `จาก ${fmt(d.rated)} งานที่ได้รับคะแนน`, size: 'xs', color: HEAD_SOFT, wrap: true }
              ]
            }
          ]
        },
        { type: 'text', text: `👷 ช่างในทีม ${fmt(d.technicians)} คน`, size: 'xs', color: HEAD_SOFT, wrap: true }
      ]
    },
    body: { type: 'box', layout: 'vertical', paddingAll: '16px', spacing: 'md', contents: body },
    footer: { type: 'box', layout: 'vertical', paddingAll: '12px', spacing: 'sm', contents: footer },
    styles: { footer: { separator: true, separatorColor: TRACK } }
  }
}

/** ข้อความสำรอง (เครื่องที่แสดง Flex ไม่ได้ และใช้เป็น altText) */
export function teamSummaryToText(d: TeamSummary): string {
  const lines = [
    `🛠️ ${d.test ? '[ทดสอบ] ' : ''}สรุปทีมซ่อมบำรุง ${thaiDate(d.date)}: คะแนนเฉลี่ยทีม ${score(d.averageScore)}`,
    `ได้รับมอบหมาย ${fmt(d.assigned)} · ค้างดำเนินการ ${fmt(d.pending)} · เสร็จสิ้น ${fmt(d.completed)} · ได้รับคะแนน ${fmt(d.rated)}`
  ]
  d.rows.slice(0, MAX_SHOWN).forEach((r, i) => {
    lines.push(`${i + 1}. ${r.name} · ${score(r.score)} · ค้าง ${fmt(r.pending)} · เสร็จ ${fmt(r.completed)}`)
  })
  return lines.join('\n')
}
