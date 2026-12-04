import test from 'node:test'
import assert from 'node:assert/strict'
import { matchesMaterialSearch as matches } from '../src/lib/npi/material-search'

const dates = {
  requiredDate: '2026-12-03',
  currentCommittedDate: '2027-01-09',
  actualCompleteDate: '2026-11-28',
}

test('date searches only match the selected field, defaulting to the current forecast', () => {
  assert(matches('2027/1/9', [], dates))
  assert(!matches('2026/12/3', [], dates))
  assert(!matches('11/28', [], dates))
  assert(matches('2026/12/3', [], dates, 'requiredDate'))
  assert(matches('11/28', [], dates, 'actualCompleteDate'))
  assert(!matches('2027/1/9', [], dates, 'actualCompleteDate'))
})

test('full dates, month/day and year/month do not confuse days, months or years', () => {
  for (const query of [
    '2026-12-03',
    '2026/12/3',
    ' 12/3 ',
    '12-03',
    '12.3',
    '2026-12',
    '2026/12',
  ])
    assert(matches(query, [], dates, 'requiredDate'), query)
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
    assert(!matches(query, [], dates, 'requiredDate'), query)
  assert(!matches('12/3', [], { currentCommittedDate: '2026-12-30' }))
  assert(!matches('2026-1', [], { currentCommittedDate: '2026-11-03' }))
  assert(matches('2/29', [], { currentCommittedDate: '2028-02-29' }))
})

test('a date in a code, specification or name never bypasses the selected date field', () => {
  assert(!matches('2026-12-03', ['PART-2026-12-03', '12/3'], dates))
  assert(!matches('12/3', ['PART-2026-12-03', '12/3'], dates))
  assert(!matches('2026-12', ['2026-12材料'], dates))
  assert(!matches('2026-12-03', ['2026-12-03'], null))
  assert(matches('2026-12-03', ['PART-2026-12-03'], dates, 'text'))
  assert(matches('12/3', ['12/3'], dates, 'text'))
  assert(!matches('2026/12/3', ['没有该编码'], dates, 'text'))
})

test('ordinary text searches retain case-insensitive partial matching', () => {
  assert(matches(' part-a ', ['PART-ABC', '电机机座'], dates))
  assert(matches('机座', ['PART-ABC', '电机机座'], dates))
  assert(matches('PART-2026-12-03', ['PART-2026-12-03'], null))
  assert(!matches('PART 机座', ['PART-ABC', '电机机座'], dates))
})

test('missing forecasts never fall back to a required or actual date', () => {
  assert(matches(' ', [], null))
  assert(!matches('12/3', [null, undefined], null))
  assert(
    !matches('12/3', [], {
      requiredDate: '2026-12-03',
      currentCommittedDate: '',
      actualCompleteDate: '2026-12-03',
    }),
  )
  assert(!matches('12/3', [], { requiredDate: null }, 'requiredDate'))
})
