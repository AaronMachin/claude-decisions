import { expect, test } from 'claude-code/testing'

import { standDown } from './stand-down'

const HOME = { HOME: '/home/test' }
const PLUGIN = '/home/test/.local/share/inout/plugins/decisions'

test('stands down with INOUT_TAB_ID set and the plugin folder there', async () => {
  expect(await standDown({ ...HOME, INOUT_TAB_ID: '3' }, p => p === PLUGIN)).toBe(true)
})

test('works when INOUT_TAB_ID is missing', async () => {
  expect(await standDown(HOME, () => true)).toBe(false)
})

test('works when the plugin folder is missing', async () => {
  expect(await standDown({ ...HOME, INOUT_TAB_ID: '3' }, () => false)).toBe(false)
})

test('respects INOUT_STATE_DIR, and an empty one counts as unset', async () => {
  const env = { ...HOME, INOUT_TAB_ID: '3', INOUT_STATE_DIR: '/state' }
  expect(await standDown(env, p => p === '/state/plugins/decisions')).toBe(true)
  expect(await standDown(env, p => p === PLUGIN)).toBe(false)
  expect(await standDown({ ...env, INOUT_STATE_DIR: '' }, p => p === PLUGIN)).toBe(true)
})

test('a check that throws means do not stand down', async () => {
  const boom = () => {
    throw new Error('no')
  }
  expect(await standDown({ ...HOME, INOUT_TAB_ID: '3' }, boom)).toBe(false)
  expect(await standDown({ ...HOME, INOUT_TAB_ID: '3' }, () => Promise.reject(new Error('no')))).toBe(false)
})
