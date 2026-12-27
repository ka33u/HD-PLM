// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict'
import { eq, sql } from 'drizzle-orm'
import { today } from '../../src/lib/npi/domain'
import type { deliveryFixture } from './delivery-fixture'

// Never point this at an existing DB. The fixture creates and migrates a unique
// PostgreSQL database. No application credentials or live data are required.
export async function seedPerformance(
  f: Awaited<ReturnType<typeof deliveryFixture>>,
  scale: number,
) {
  const { db, s, actors } = f
  const day = today()
  const date = (offset: number) =>
    new Date(Date.parse(day) + 86400000 * offset).toISOString().slice(0, 10)
  const sizes = [
    43,
    70,
    62,
    51,
    41,
    51,
    59,
    60,
    ...Array<number>(9).fill(44),
    46,
  ]
  const active: string[] = []
  for (let batch = 0; batch < scale; batch++) {
    for (const [i, size] of sizes.entries()) {
      const id: string = (
        await f.call(
          'technical',
          '/projects',
          'POST',
          {
            name: '直接交付电机',
            motorModel: 'YE5-250M-4 55kW',
            code: `BENCH-${batch}-${i}`,
            customer: '测试客户' + i,
            orderQuantity: i + 1,
            technicalOwnerId: actors.technical!.id,
            manufacturingOwnerId:
              actors[i % 4 === 0 ? 'nextMfg' : 'manufacturing']!.id,
            requiredKitDate: date((i % 7) - 2),
            prototypeRequiredDate: date((i % 7) + 1),
          },
          201,
        )
      ).id
      await f.importBom(id, size - 1)
      // 164 previous-version BOM rows, all carried forward without duplicating tasks.
      if ([1, 3, 17].includes(i)) await f.importBom(id, size - 1)
      await db
        .update(s.npiProjects)
        .set({
          currentNpiStage: (
            ['design', 'manufacturing', 'prototype', 'test', 'trial'] as const
          )[i % 5],
          ...(i >= 8
            ? { deletedAt: new Date(), deletionReason: '基准回收项目' }
            : {}),
        })
        .where(eq(s.npiProjects.programId, id))
      if (i < 8) active.push(id)
    }
  }
  // Distribute purchasing, overdue, completed and pending work deterministically.
  await db.execute(sql`
   update npi_tracking_items t set owner_id=${actors.procurement!.id}, tracking_type='purchase'
   from npi_bom_items b where t.bom_item_id=b.id and (b.row->>'rowNo')::int % 3=0`)
  await db.execute(sql`
   with ranked as (
    select t.id,row_number() over(order by t.name,p.code) n
    from npi_tracking_items t join projects p on p.id=t.program_id
   )
   update npi_tracking_items t set
     first_committed_date=${day}::date+(r.n%10)::int-4,
     current_committed_date=${day}::date+(r.n%10)::int-4,
     actual_complete_date=case when r.n%3=0 then ${day}::date-2 end
   from ranked r where t.id=r.id and r.n<=${496 * scale}`)
  await db.execute(sql`
   insert into npi_promise_history(program_id,object_id,object_type,new_committed_date,reason,changed_by,changed_at)
   select program_id,id,'TRACKING_ITEM',current_committed_date,'首次回复',owner_id,now()-interval '6 days'
   from npi_tracking_items where current_committed_date is not null`)
  await db.execute(sql`
   insert into npi_events(program_id,object_id,action,detail,actor_id,created_at)
   select program_id,object_id::text,'PROMISE_CHANGED',jsonb_build_object('currentCommittedDate',new_committed_date),changed_by,changed_at
   from npi_promise_history`)
  await db.execute(sql`
   insert into npi_events(program_id,object_id,action,detail,actor_id,created_at)
   select program_id,id::text,'COMPLETED',jsonb_build_object('actualCompleteDate',actual_complete_date),owner_id,now()-interval '2 days'
   from npi_tracking_items where actual_complete_date is not null`)
  await db.execute(sql`
   insert into npi_events(program_id,object_id,action,detail,actor_id,created_at)
   select t.program_id,t.id::text,'DETAILS_UPDATED',jsonb_build_object('name',t.name),t.owner_id,now()-interval '3 days'
   from npi_tracking_items t join projects p on p.id=t.program_id order by t.name,p.code
   limit (select ${1153 * scale}::int-count(*) from npi_events)`)
  await db.execute(
    sql`analyze npi_tracking_items,npi_events,npi_promise_history,npi_projects,npi_bom_items,npi_bom_imports`,
  )
  const [counts] = await db.execute(sql`select
  (select count(*)::int from npi_projects) projects,
  (select count(*)::int from npi_tracking_items t join npi_projects p on p.program_id=t.program_id where deleted_at is null) visible,
  (select count(*)::int from npi_tracking_items) items,
  (select count(*)::int from npi_bom_items) bom,
  (select count(*)::int from npi_events) events,
  (select count(*)::int from npi_promise_history) promises`)
  for (const [key, n] of Object.entries({
    projects: 18,
    visible: 437,
    items: 879,
    bom: 1025,
    events: 1153,
    promises: 496,
  }))
    assert.equal(counts![key], n * scale, key)
  const id = active[1]!
  const plans: Record<string, unknown> = {}
  for (const [name, query] of Object.entries({
    tracking: sql`select * from npi_tracking_items where program_id=${id} order by created_at,name`,
    events: sql`select * from npi_events where program_id=${id} order by created_at desc limit 25`,
    promises: sql`select * from npi_promise_history where program_id=${id} order by changed_at desc`,
  })) {
    const rows = await db.execute(
      sql`explain(analyze,buffers,format json) ${query}`,
    )
    plans[name] = rows[0]!['QUERY PLAN']
  }
  return { id, counts, plans }
}
