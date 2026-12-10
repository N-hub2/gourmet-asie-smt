// Tables of the dining room, transcribed from the owner's annotated plan (2026-12-11).
// On the plan: N = banquette, C = chaises, CN = both; the number is the maximum party size.
// Zone and seating are display information. The database only stores name and capacity.
export type Zone = 'A' | 'B' | 'C' | 'D'
export type Seating = 'banquette' | 'chaises' | 'banquette et chaises'
export interface FloorTable { name: string; zone: Zone; sector: string | null; seating: Seating; capacity: number }

const table = (zone: Zone, seating: Seating, capacity: number) => (number: number): FloorTable => ({
  name: `${zone}${number}`, zone, seating, capacity,
  // Zone A has four sectors of four tables: ZA1 = A1–A4, … ZA4 = A13–A16.
  sector: zone === 'A' ? `ZA${Math.ceil(number / 4)}` : null,
})
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
// Maximum party size of C1 to C14, in order.
const zoneC = [6, 8, 10, 2, 2, 4, 2, 2, 2, 6, 6, 14, 2, 2]

export const floorPlan: readonly FloorTable[] = [
  ...range(1, 16).map(table('A', 'banquette', 4)),
  ...range(1, 4).map(table('B', 'banquette et chaises', 6)),
  table('B', 'banquette', 4)(5),
  table('B', 'chaises', 2)(6),
  ...zoneC.map((capacity, index) => table('C', 'chaises', capacity)(index + 1)),
  ...range(1, 2).map(table('D', 'banquette', 7)),
  table('D', 'chaises', 9)(3),
  ...range(4, 5).map(table('D', 'banquette', 4)),
  table('D', 'chaises', 24)(6),
  ...range(7, 9).map(table('D', 'banquette', 4)),
  ...range(10, 11).map(table('D', 'chaises', 2)),
]

const positions = new Map(floorPlan.map((entry, index) => [entry.name, index]))
export function floorTable(name: string): FloorTable | undefined {
  const position = positions.get(name)
  return position === undefined ? undefined : floorPlan[position]
}

export interface TableGroup<T> { key: string; title: string; tables: T[] }
/** Groups by zone in plan order (A2 before A10). Unknown names are kept, last. */
export function groupByZone<T extends { tableName: string }>(tables: readonly T[]): TableGroup<T>[] {
  const groups = new Map<string, TableGroup<T>>()
  const position = (row: T) => positions.get(row.tableName) ?? Number.MAX_SAFE_INTEGER
  const sorted = [...tables].sort((a, b) => position(a) - position(b) || a.tableName.localeCompare(b.tableName, 'fr', { numeric: true }))
  for (const row of sorted) {
    const zone = floorTable(row.tableName)?.zone
    const key = zone ?? 'autres'
    const group = groups.get(key) ?? { key, title: zone ? `Zone ${zone}` : 'Autres tables', tables: [] }
    group.tables.push(row)
    groups.set(key, group)
  }
  return [...groups.values()]
}
