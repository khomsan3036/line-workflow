import { pool } from '../src/db'
import { config } from '../src/config'
import type { ChannelKey } from '../src/line/client'
import { getGroup } from '../src/services/groups'
import { sendAndLog } from '../src/services/messaging'
import { buildTeamSummaryCard, parseTeamSummary, teamSummaryToText } from '../src/services/teamSummaryFlex'

// ---------------------------------------------------------------------------
// ทดสอบการ์ด "สรุปทีมซ่อมบำรุง" — ส่งตรงเข้า LINE โดยไม่ต้องผ่าน RabbitMQ
// ของจริงมาจาก maintenance-repair-service (category maintenance_team_summary) ผ่าน src/services/maintenanceEvents.ts
//
//   npm run team-summary-card -- --to=Uxxxx                       ตัวเลขจริงจาก repair-service (ค่าเริ่มต้น http://localhost:5119)
//   npm run team-summary-card -- --to=Uxxxx --api=https://host    อ่านจาก repair-service ตัวอื่น
//   npm run team-summary-card -- --to=Uxxxx --sample              ข้อมูลตัวอย่าง (ไม่ต้องมี repair-service)
//   npm run team-summary-card -- --json                           พิมพ์ Flex JSON (วางใน Flex Simulator ได้) ไม่ส่ง
//   npm run team-summary-card -- --to=Cxxxx --dry-run             ไม่ส่งจริง
//
// ต้องระบุ --to เสมอ: ไม่มีปลายทางตั้งต้น เพื่อไม่ให้การ์ดทดสอบหลุดเข้ากลุ่มทีมซ่อมบำรุงจริง
// ---------------------------------------------------------------------------

function arg(name: string): string | undefined {
  return process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=')
}

const SAMPLE_PEOPLE: [string, string, number, number, number, number, number][] = [
  ['สุรศักดิ์ ศิริกาล', 'Technician — Maintenance', 5, 7, 0, 7, 6],
  ['นายนเรศ กระตาย', 'Technician — Maintenance', 5, 4, 1, 3, 3],
  ['นันทวัน เลาะหมุด', 'Engineer — Maintenance', 5, 1, 0, 1, 1],
  ['น.ส.อินทุอร วินัยธนอม', 'Administrator M/T — MAINTENANCE', 4.95, 9, 2, 7, 6],
  ['นายทวีป ท่าอุเทน', 'Supervisor (Electrician) — MAINTENANCE', 4.84, 17, 0, 17, 17],
  ['นายยุทธนา นางาม', 'Maintenance Engineer — MAINTENANCE', 4.84, 5, 1, 4, 4],
  ['นายสิทธิโชค เพ็งวัน', 'Electrical Engineer — MAINTENANCE', 4.67, 6, 0, 6, 6],
  ['นายณัฐวุฒิ กำแพงคำ', 'Technician — MAINTENANCE', 3.96, 8, 0, 8, 8]
]

/** payload ตัวอย่างรูปแบบเดียวกับที่ repair-service ส่ง (metadata เป็น string ทั้งหมด) */
function samplePayload(): Record<string, unknown> {
  const rows = SAMPLE_PEOPLE.map(([name, position, score, assigned, pending, completed, rated]) => ({
    name, position, score, assigned, pending, completed, rated
  }))
  const sum = (k: 'assigned' | 'pending' | 'completed' | 'rated') => rows.reduce((s, r) => s + r[k], 0)
  const rated = sum('rated')
  const avg = rated > 0 ? rows.reduce((s, r) => s + r.score * r.rated, 0) / rated : 0
  return {
    category: 'maintenance_team_summary',
    metadata: {
      test: 'true',
      date: new Date().toISOString().slice(0, 10),
      time: '08:00',
      technicians: String(rows.length + 2),
      averageScore: avg.toFixed(2),
      assigned: String(sum('assigned')),
      pending: String(sum('pending')),
      completed: String(sum('completed')),
      rated: String(rated),
      pendingTechnicians: String(rows.filter((r) => r.pending > 0).length),
      rows: JSON.stringify(rows)
    }
  }
}

/** payload จริงจาก repair-service: GET /api/repair-requests/team-notify/preview */
async function livePayload(api: string): Promise<Record<string, unknown>> {
  const url = `${api.replace(/\/$/, '')}/api/repair-requests/team-notify/preview`
  const res = await fetch(url, { headers: { 'X-User': 'script:team-summary-card' } })
  if (!res.ok) throw new Error(`${url} ตอบ HTTP ${res.status} (repair-service ตัวใหม่ build แล้วหรือยัง? หรือใช้ --sample)`)
  const body = (await res.json()) as { data?: Record<string, unknown> } & Record<string, unknown>
  return (body.data ?? body) as Record<string, unknown>
}

async function main(): Promise<void> {
  const payload = process.argv.includes('--sample') ? samplePayload() : await livePayload(arg('api') ?? 'http://localhost:5119')
  const summary = parseTeamSummary(payload, config.maintenance.webUrl)
  if (!summary) throw new Error('payload ไม่ใช่สรุปทีมซ่อมบำรุง (category ไม่ตรง)')
  const contents = buildTeamSummaryCard(summary)

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(contents, null, 2))
    return
  }

  const targets = arg('to')?.split(',').map((s) => s.trim()).filter(Boolean) ?? []
  if (targets.length === 0) {
    console.log('[team-summary-card] ต้องระบุปลายทาง: --to=Uxxxx (ผู้ใช้) หรือ --to=Cxxxx (กลุ่ม)')
    return
  }
  const forced = arg('channel')
  if (forced && forced !== 'hr' && forced !== 'mt') throw new Error('--channel ต้องเป็น hr หรือ mt')

  console.log(
    `[team-summary-card] คะแนนเฉลี่ยทีม ${summary.averageScore.toFixed(2)} · มอบหมาย ${summary.assigned} · ค้าง ${summary.pending} · ` +
      `เสร็จ ${summary.completed} · ได้คะแนน ${summary.rated} · ช่าง ${summary.technicians} คน`
  )
  for (const id of targets) {
    const isGroup = id.startsWith('C')
    const group = isGroup ? await getGroup(id) : null
    const channel = (forced as ChannelKey | undefined) ?? group?.channel ?? config.maintenance.channel
    const result = await sendAndLog({
      targetType: isGroup ? 'group' : 'user',
      targetId: id,
      targetName: group?.group_name ?? undefined,
      kind: 'flex',
      altText: teamSummaryToText(summary).slice(0, 400),
      contents,
      sentBy: 'script:team-summary-card',
      dryRun: process.argv.includes('--dry-run'),
      channel
    })
    console.log(`  ${id.slice(0, 8)}… (OA ${channel}): ${result.status}${result.error ? ` (${result.error})` : ''}`)
  }
}

main()
  .then(() => pool.end())
  .catch(async (err) => {
    console.error('[team-summary-card] ผิดพลาด:', err instanceof Error ? err.message : err)
    await pool.end()
    process.exit(1)
  })
