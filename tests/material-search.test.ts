import test from 'node:test'
import assert from 'node:assert/strict'
import { matchesMaterialSearch as matches } from '../src/lib/npi/material-search'

const dates = {
  requiredDate: '2026-12-03',
  currentCommittedDate: '2027-01-09',
  actualCompleteDate: '2026-11-28',
}

test('material search finds requirements, latest forecasts and actual dates in common formats', () => {
  for (const query of [
    '2026-12-03',
    '2026/12/3',
    ' 12/3 ',
    '12-03',
    '12.3',
    '2026-12',
    '2026/12',
    '2027/1/9',
    '01/09',
    '2027-1',
    '2026-11-28',
    '11/28',
  ])
    assert(matches(query, ['机座'], dates), query)
})

test('date search does not confuse days, months, years or incomplete dates', () => {
  for (const query of [
    '12/30',
    '12/1',
    '2027/12/3',
    '2026-1',
    '2026-11-2',
    '2026-12-',
    '2026/13/3',
    '2026/12/32',
  ])
    assert(!matches(query, ['机座'], dates), query)
  assert(!matches('12/3', [], { requiredDate: '2026-12-30' }))
  assert(!matches('2026-1', [], { requiredDate: '2026-11-03' }))
  assert(matches('2/29', [], { requiredDate: '2028-02-29' }))
})

test('text and date-shaped material codes retain case-insensitive partial matching', () => {
  assert(matches(' part-a ', ['PART-ABC', '电机机座'], dates))
  assert(matches('机座', ['PART-ABC', '电机机座'], dates))
  assert(matches('2026-12-03', ['PART-2026-12-03'], null))
  assert(!matches('PART 机座', ['PART-ABC', '电机机座'], dates))
})

test('empty searches and tasks without replies or dates remain safe', () => {
  assert(matches(' ', [], null))
  assert(!matches('12/3', [null, undefined], null))
  assert(
    !matches('12/3', [], {
      requiredDate: null,
      currentCommittedDate: '',
      actualCompleteDate: undefined,
    }),
  )
})
