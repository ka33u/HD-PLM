// SPDX-License-Identifier: AGPL-3.0-or-later
import { sql } from 'drizzle-orm'
import { npiBomItems } from '../db/schema/npi'
import type { BomRow } from './bom'

// Keep every field used by search, the detail dialog and online revision.
// The ERP source cells and rule diagnostics remain in the immutable import.
export const compactBomRow = sql<BomRow>`jsonb_set(${npiBomItems.row} - 'trackingSuggestion', '{rawData}', '{}'::jsonb)`
