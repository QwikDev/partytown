import * as assert from 'uvu/assert';
import {
  serializeForWorker,
  deserializeFromWorker,
} from '../../src/lib/sandbox/main-serialization';
import {
  serializeForMain,
  deserializeFromMain,
} from '../../src/lib/web-worker/worker-serialization';
import { suite } from './utils';

const test = suite();

// the sync messenger carries values as JSON
const send = (value: any) => JSON.parse(JSON.stringify(value));

test('a Date keeps its time from the main thread to the worker', ({ win }) => {
  (globalThis as any).window = win;
  const value = { birthday: new Date(86400000), list: [new Date(0)] };
  const result = deserializeFromMain(null, null, [], send(serializeForWorker('w', value)));
  assert.instance(result.birthday, Date);
  assert.is(result.birthday.getTime(), 86400000);
  assert.is(result.list[0].getTime(), 0);
});

test('a Date keeps its time from the worker to the main thread', () => {
  const value = { birthday: new Date(86400000) };
  const result = deserializeFromWorker(null as any, send(serializeForMain('w', 'i', value)));
  assert.instance(result.birthday, Date);
  assert.is(result.birthday.getTime(), 86400000);
});

test('an invalid Date stays invalid', ({ win }) => {
  (globalThis as any).window = win;
  const toWorker = send(serializeForWorker('w', new Date('nope')));
  assert.ok(Number.isNaN(deserializeFromMain(null, null, [], toWorker).getTime()));
  const toMain = send(serializeForMain('w', 'i', new Date('nope')));
  assert.ok(Number.isNaN(deserializeFromWorker(null as any, toMain).getTime()));
});

test('an object that only has the Date constructor name stays an object', ({ win }) => {
  (globalThis as any).window = win;
  const value = { constructor: { name: 'Date' }, value: 1 };
  const result = deserializeFromMain(null, null, [], send(serializeForWorker('w', value)));
  assert.is(result.value, 1);
});

test.run();
