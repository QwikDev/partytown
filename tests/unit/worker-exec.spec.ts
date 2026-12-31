import * as assert from 'uvu/assert';
import { getTopLevelFnNames, run, replaceThisInSource } from '../../src/lib/web-worker/worker-exec';
import { suite } from './utils';
const test = suite();

test('add window id to postMessage() when cross-origin', ({ env, win, winId }) => {
  env.$isSameOrigin$ = false;
  let result = false;
  win.parent.postMessage = function (postMessageWinId: string, msg: string) {
    result = postMessageWinId === winId && msg === '88';
  };
  const s = `
    parent.postMessage('88');
  `;
  run(env, s);
  assert.is(result, true);
});

test('do not add window id to postMessage() when same-origin', ({ env, win }) => {
  env.$isSameOrigin$ = true;
  let result = '';
  win.parent.postMessage = function (msg: string) {
    result = msg;
  };
  const s = `
    parent.postMessage('88');
  `;
  run(env, s);
  assert.is(result, '88');
});

test('Class this', ({ env, win }) => {
  const s = `
    class Cls {
      constructor() {
        window.result = this === window;
      }
    }
    new Cls();
  `;
  run(env, s);
  assert.is(win.result, false);
});

test('manually define global functions', ({ env, win, config }) => {
  config.globalFns = ['abc', 'xyz'];
  const s1 = `
    function abc() {
      return true;
    }
    function xyz() {
      return true;
    }
  `;
  const s2 = `
    window.result = window.abc() && window.xyz();
  `;
  run(env, s1);
  run(env, s2);
  assert.is(win.result, true);
});

test('manually define global functions in try/catch', ({ env, win, config }) => {
  config.globalFns = ['abc', 'xyz'];
  const s1 = `
    try {
      function abc() {
        return true;
      }
      function xyz() {
        return true;
      }
    } catch(err) {}
  `;
  const s2 = `
    window.result = window.abc() && window.xyz();
  `;
  run(env, s1);
  run(env, s2);
  assert.is(win.result, true);
});

test('top-level functions are added to window', ({ env, win }) => {
  run(env, `function abc() { return 'abc'; } async function xyz() {}`);
  run(env, `window.result = [abc(), window.abc(), typeof window.xyz].join();`);
  assert.is(win.result, 'abc,abc,function');
});

test('top-level functions are on window while their script runs', ({ env, win }) => {
  run(env, `window.result = window.abc(); function abc() { return 'hoisted'; }`);
  assert.is(win.result, 'hoisted');
});

test('the last script that declares a function wins', ({ env, win }) => {
  run(env, `function abc() { return 1; } window.first = () => abc();`);
  run(env, `function abc() { return 2; }`);
  assert.is(win.abc(), 2);
  assert.is(win.first(), 1);
});

test('nested functions and function expressions stay out of window', ({ env, win }) => {
  run(
    env,
    `
    (function () { function a() {} })();
    const b = function b() {};
    window.c = 1;
    !function c() {}();
    function outer() { function d() {} }
  `
  );
  assert.is(win.a, undefined);
  assert.is(win.b, undefined);
  assert.is(win.c, 1);
  assert.is(win.d, undefined);
  assert.type(win.outer, 'function');
});

test('a function named like a window property replaces it', ({ env, win }) => {
  let assigned = false;
  Object.defineProperty(win, 'status', {
    get: () => '',
    set: () => (assigned = true),
    configurable: true,
  });
  run(env, `function status() { return 'fn'; }`);
  assert.is(win.status(), 'fn');
  assert.is(assigned, false);
});

test('a function does not replace a class Partytown needs', ({ env, win }) => {
  win.Node = 'Partytown class';
  env.$reservedNames$ = new Set(['Node']);
  run(env, `function Node() {} window.result = typeof Node;`);
  assert.is(win.Node, 'Partytown class');
  assert.is(win.result, 'function');
});

test('a name found by mistake does not break the script', ({ env, win }) => {
  const script = `{} /'/.test(''); let z = ';function b(){}'; const b = 1; window.result = b;`;
  assert.equal(getTopLevelFnNames(script), ['b']);
  run(env, script);
  assert.is(win.result, 1);
});

test('a script can have its own Object', ({ env, win }) => {
  run(env, `const Object = {}; function a() {}`);
  assert.type(win.a, 'function');
  run(env, `function Object() {} function b() {}`);
  run(env, `function c() {}`);
  assert.type(win.b, 'function');
  assert.type(win.c, 'function');
});

test('find top-level function names', () => {
  const names = (code: string) => getTopLevelFnNames(code).join();

  assert.is(names('function a(){}async function b(){}function*c(){}function a(){}'), 'a,b,c');
  assert.is(names('call()\nfunction a(){}'), 'a');
  assert.is(names('i++\nfunction $ä(){}'), '$ä');
  assert.is(names('<!-- function a(){}\nfunction b(){}'), 'b');
  assert.is(names('/* function a(){} */ // function b(){}\nfunction c(){}'), 'c');
  assert.is(names('function/* x */a(){} function // *\n * /**/ b(){}'), 'a,b');
  assert.is(names('function a\u00a0(){} function\ufeffb(){}'), 'a,b');
  assert.is(names('function a\\u0062(){} function \\u0062(){} function c(){}'), 'c');

  // brackets and quotes in literals
  assert.is(names(`x = '{\\'{'; y = "}"; function a(){}`), 'a');
  assert.is(names('x = `{ ${ `}${ { y: 1 } }` } function b(){}`; function a(){}'), 'a');
  assert.is(names('x = /[/{"]/; function a(){}'), 'a');
  assert.is(names('x = y / z; function a(){} // /'), 'a');
  assert.is(names('o.return / 2; function a(){} b / c'), 'a');

  assert.is(names('x = of / 2; function a(){} b / c'), 'a');
  assert.is(names('class A { #in = 1; b() { return this.#in / 2 } } function a(){} b / c'), 'a');
  assert.is(names('x = 1./y; function a(){} b / c'), 'a');
  assert.is(names('x = "{\\\r\n"; function a(){}'), 'a');
  assert.is(names('if (f(x)) /;function b(){}/.test(x); function a(){}'), 'a');
  assert.is(names('while (x) /{/.test(x); for (;;) /}/.test(x); function a(){}'), 'a');
  assert.is(names('do { i++ } while (i < 3)\nfunction a(){}'), 'a');
  assert.is(names('x = o.if(y) / 2; function a(){} b / c'), 'a');

  // not declarations
  assert.is(names('x = async function a(){}; y = z => function b(){}'), '');
  assert.is(names('call(function a(){}); void function b(){}(); functional'), '');
  assert.is(names('try { function a(){} } catch (e) {}'), '');
  assert.is(names('if (x) function a(){} else function b(){}'), '');
  assert.is(names('x = async/* y */function a(){}; y = async /* * */ function b(){}'), '');

  // a line break after `async` ends the statement
  assert.is(names('x = async\nfunction a(){}'), 'a');
  assert.is(names('x = async/*\n*/function a(){}'), 'a');
  assert.is(names('async /* x */ function a(){} do x(); while (y) async function b(){}'), 'a,b');

  // a regex literal that looks like a division: better none than a wrong one
  assert.is(names('if (x) y; else {} /{/.test(x); function a(){}'), '');
  assert.is(names('if (x) {} /}/.test(x); function a(){}'), '');
  assert.is(names('x = `${'), '');
  assert.is(names('{} /this function in/.test(x); {} /a function 2/.test(x)'), '');
});

test('this is window', ({ env, win }) => {
  const s = `window.result = this === window;`;
  run(env, s);
  assert.is(win.result, true);
});

test('window is window', ({ env, win }) => {
  const s = `window.result = window === window;`;
  run(env, s);
  assert.is(win.result, true);
});

test('We should replace `this` keyword more or less sane', ({ env, win }) => {
  const replaceSymbol = '__this';
  const r = function (code: string) {
    return replaceThisInSource(code, replaceSymbol);
  };

  // Should replace:
  assert.is(r('{this:123}'), '{this:123}');
  assert.is(
    r('console.log("I liked this product"); this.go();'),
    'console.log("I liked this product"); __this.go();'
  );
  assert.is(r('// skip this comment\nthis.go();'), '// skip this comment\n__this.go();');
  assert.is(r('/* and this one */ this.go();'), '/* and this one */ __this.go();');
  assert.is(r('`text ${fn({ a: this.b })} more this text`'), '`text ${fn({ a: __this.b })} more this text`');
  assert.is(r('a.this'), 'a.this');
  assert.is(r('[`kathis`]'), '[`kathis`]');
  assert.is(r('{ ...this.opts };'), '{ ...__this.opts };');
  assert.is(r('{ ...this.opts };this.lol;'), '{ ...__this.opts };__this.lol;');

  const input = `
    // Should replace:
    { ...this.opts };this.lol;
    this
    this.test
    log(this.variable)
    \`hello \${CONST} is \${this.CONST2}\`

    // Should not replace:
    ['this', "this", \`this\`]
    {this:123}
    { this: 123 }
    'sadly we fail at this simple string'
    "same as this"
    \`and this is \${false} too\`;
    a.b.this
    let _this, This, $this
  `;
  const rez = replaceThisInSource(input, `__this`);

  const out = `
    // Should replace:
    { ...__this.opts };__this.lol;
    __this
    __this.test
    log(__this.variable)
    \`hello \${CONST} is \${__this.CONST2}\`

    // Should not replace:
    ['this', "this", \`this\`]
    {this:123}
    { this: 123 }
    'sadly we fail at this simple string'
    "same as this"
    \`and this is \${false} too\`;
    a.b.this
    let _this, This, $this
  `;

  assert.is(rez, out);
});

test('properly replaces this is js window context', ({ env, win }) => {
  const s = `
    let a = { this: 123 };
    window.result = a.this;
  `;
  run(env, s);
  assert.is(win.result, 123);
});

test.run();
