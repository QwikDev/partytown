import * as assert from 'uvu/assert';
import { serializeForWorker } from '../../src/lib/sandbox/main-serialization';
import { SerializedType } from '../../src/lib/types';
import { suite } from './utils';

const test = suite();

test('serializes underscore-prefixed members, excludes partytown internals', ({ win }) => {
  (globalThis as any).window = win;
  const serialized = serializeForWorker('w', { __key: 88, _pttab: 1, ok: 2 })!;
  assert.is(serialized[0], SerializedType.Object);
  const obj = serialized[1] as any;
  assert.equal(obj.__key, [SerializedType.Primitive, 88]);
  assert.equal(obj.ok, [SerializedType.Primitive, 2]);
  assert.is(obj._pttab, undefined);
});

test('serializes event composedPath as path', ({ win }) => {
  (globalThis as any).window = win;
  const event = new win.Event('click');
  (event as any).composedPath = () => [];
  const serialized = serializeForWorker('w', event)!;
  assert.is(serialized[0], SerializedType.Event);
  const obj = serialized[1] as any;
  assert.is(obj.path[0], SerializedType.Array);
  assert.equal(obj.path[1], []);
});

test.run();
