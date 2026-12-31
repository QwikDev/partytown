import { VERSION } from '../build-modules/version';
import { logWorker } from '../log';
import {
  CallType,
  type EventHandler,
  type InitializeScriptData,
  type InstanceId,
  NodeName,
  type ResolveUrlType,
  StateProp,
  type WebWorkerEnvironment,
  type WinId,
  type WorkerInstance,
  WorkerMessageType,
} from '../types';
import { debug, len, trustedType } from '../utils';
import { environments, partytownLibUrl, webWorkerCtx } from './worker-constants';
import { callMethod, setter } from './worker-proxy';
import { getOrCreateNodeInstance } from './worker-constructors';
import { getInstanceStateValue, setInstanceStateValue } from './worker-state';

export const initNextScriptsInWebWorker = async (initScript: InitializeScriptData) => {
  let winId = initScript.$winId$;
  let instanceId = initScript.$instanceId$;
  let instance = getOrCreateNodeInstance(winId, instanceId, NodeName.Script);
  let scriptContent = initScript.$content$;
  let scriptSrc = initScript.$url$;
  let scriptOrgSrc = initScript.$orgUrl$;
  let errorMsg = '';
  let env = environments[winId];
  let rsp: Response;
  let javascriptContentTypes = [
    'text/jscript',
    'text/javascript',
    'text/x-javascript',
    'application/javascript',
    'application/x-javascript',
    'text/ecmascript',
    'text/x-ecmascript',
    'application/ecmascript',
  ];

  if (scriptSrc) {
    try {
      scriptSrc = resolveToUrl(env, scriptSrc, 'script') + '';

      setInstanceStateValue(instance!, StateProp.url, scriptSrc);

      if (debug && webWorkerCtx.$config$.logScriptExecution) {
        logWorker(`Execute script src: ${scriptOrgSrc}`, winId);
      }

      rsp = await fetch(scriptSrc);
      if (rsp.ok) {
        let responseContentType = rsp.headers.get('content-type');
        let shouldExecute = javascriptContentTypes.some((ct) =>
          responseContentType?.toLowerCase?.().includes?.(ct)
        );
        if (shouldExecute) {
          scriptContent = await rsp.text();
          env.$currentScriptId$ = instanceId;
          run(env, scriptContent, scriptOrgSrc || scriptSrc);
        }
        runStateLoadHandlers(instance!, StateProp.loadHandlers);
      } else {
        errorMsg = rsp.statusText;
        runStateLoadHandlers(instance!, StateProp.errorHandlers);
      }
    } catch (urlError: any) {
      // fetch errors here are network or CORS failures (a 404 is handled
      // above), meaning the worker can't read the script, e.g. GTM's debug
      // bootstrap has no CORS headers. Run it on the main thread instead,
      // same as the browser would without partytown
      if (debug && webWorkerCtx.$config$.logScriptExecution) {
        logWorker(`Fallback script to main: ${scriptOrgSrc || scriptSrc}`, winId);
      }
      const el = (env.$document$ as any).createElement('script');
      setter(el, ['type'], 'text/javascript');
      setter(el, ['src'], scriptSrc);
      forwardLoadEvents(el, instance!);
      callMethod(env.$body$, ['appendChild'], [el]);
    }
  } else if (scriptContent) {
    errorMsg = runScriptContent(env, instanceId, scriptContent, winId, errorMsg);
  }

  env.$currentScriptId$ = '';

  webWorkerCtx.$postMessage$([
    WorkerMessageType.InitializedEnvironmentScript,
    winId,
    instanceId,
    errorMsg,
  ]);
};

export const runScriptContent = (
  env: WebWorkerEnvironment,
  instanceId: InstanceId,
  scriptContent: string,
  winId: WinId,
  errorMsg: string
) => {
  try {
    if (debug && webWorkerCtx.$config$.logScriptExecution) {
      logWorker(
        `Execute script: ${scriptContent
          .substring(0, 100)
          .split('\n')
          .map((l) => l.trim())
          .join(' ')
          .trim()
          .substring(0, 60)}...`,
        winId
      );
    }

    env.$currentScriptId$ = instanceId;
    run(env, scriptContent);
  } catch (contentError: any) {
    console.error(scriptContent, contentError);
    errorMsg = String(contentError.stack || contentError);
  }

  env.$currentScriptId$ = '';

  return errorMsg;
};

/**
 * Replace some `this` symbols with a new value.
 * String literals, template literal text and comments are skipped, while
 * template interpolations (`${...}`) are treated as code. Regex literals
 * are not detected, so `this` inside one is still replaced.
 * Check out the tests for examples: tests/unit/worker-exec.spec.ts
 */
export const replaceThisInSource = (scriptContent: string, newThis: string): string => {
  /**
   * We don't use Regex lookbehind, because of Safari
   */
  const FIND_THIS = /([a-zA-Z0-9_$\.\'\"\`])?(\.\.\.)?this(?![a-zA-Z0-9_$:])/g;

  const replaceInCode = (code: string) =>
    code.replace(FIND_THIS, (_, p1, p2) => {
      const prefix = (p1 || '') + (p2 || '');
      if (p1 != null) {
        return prefix + 'this';
      }
      return prefix + newThis;
    });

  let out = '';
  let code = '';
  let i = 0;
  let c: string;
  // stack of open contexts: a quote char for string/template literals,
  // or a brace depth (number) for template interpolation code
  const stack: (string | number)[] = [];

  const flushCode = () => {
    out += replaceInCode(code);
    code = '';
  };

  for (; i < len(scriptContent); i++) {
    c = scriptContent[i];
    const top = stack[len(stack) - 1];

    if (typeof top === 'string') {
      // inside a string or template literal
      out += c;
      if (c === '\\') {
        out += scriptContent[++i] || '';
      } else if (c === top) {
        stack.pop();
      } else if (top === '`' && c === '$' && scriptContent[i + 1] === '{') {
        out += scriptContent[++i];
        stack.push(0);
      }
    } else {
      // inside code (top-level or template interpolation)
      if (c === "'" || c === '"' || c === '`') {
        flushCode();
        out += c;
        stack.push(c);
      } else if (c === '/' && scriptContent[i + 1] === '/') {
        flushCode();
        const end = scriptContent.indexOf('\n', i);
        out += scriptContent.slice(i, end < 0 ? undefined : end);
        i = end < 0 ? len(scriptContent) : end - 1;
      } else if (c === '/' && scriptContent[i + 1] === '*') {
        flushCode();
        const end = scriptContent.indexOf('*/', i + 2);
        out += scriptContent.slice(i, end < 0 ? undefined : end + 2);
        i = end < 0 ? len(scriptContent) : end + 1;
      } else if (typeof top === 'number' && (c === '{' || c === '}')) {
        if (c === '{') {
          stack[len(stack) - 1] = top + 1;
          code += c;
        } else if (top === 0) {
          // interpolation closed, back inside the template literal
          flushCode();
          out += c;
          stack.pop();
        } else {
          stack[len(stack) - 1] = top - 1;
          code += c;
        }
      } else {
        code += c;
      }
    }
  }
  flushCode();
  return out;
};

// text read as code by mistake can have a name that doesn't compile, e.g. 'the function in'
const isFnName = (name: string) => {
  try {
    return !!name && !!new Function(trustedType('createScript', `function ${name}(){}`) as any);
  } catch (e) {
    return false;
  }
};

/**
 * Names of the functions a script declares at its top level, which a browser adds to `window`.
 * Functions declared in a nested block, e.g. in `try{...}`, aren't included.
 * Like `replaceThisInSource()` this isn't a full parser: when the brackets don't add up, e.g.
 * because of a regex literal it took for a division, nothing is returned.
 */
export const getTopLevelFnNames = (scriptContent: string): string[] => {
  const IDENTIFIER = '(?:[\\w$]|(?!\\s)[\\x80-\\uffff])';
  const COMMENT = '\\/\\*[^]*?\\*\\/|\\/\\/.*';
  // a line break after `async` ends the statement
  const SAME_LINE_SPACE = '(?:[^\\S\\r\\n\\u2028\\u2029]|\\/\\*(?:[^*\\r\\n]|\\*(?!\\/))*\\*\\/)';
  const TOKEN = new RegExp(
    [
      // comments
      `${COMMENT}|<!--.*`,
      // string literals
      `'[^'\\\\\\n]*(?:\\\\(?:\\r\\n|[^])[^'\\\\\\n]*)*'|"[^"\\\\\\n]*(?:\\\\(?:\\r\\n|[^])[^"\\\\\\n]*)*"`,
      // 1: function keyword, 2: function name
      `((?:async${SAME_LINE_SPACE}+)?function(?!${IDENTIFIER})(?:\\s|\\*(?!\\/)|${COMMENT})*)(${IDENTIFIER}*)`,
      `\\d[\\w.]*|${IDENTIFIER}+|\\+\\+|--|\\S`,
    ].join('|'),
    'g'
  );
  const REGEX_LITERAL = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\//y;
  const TEMPLATE_TEXT = /[^`\\$]*(?:(?:\\[^]|\$(?!\{))[^`\\$]*)*(?:`|\$\{)/y;
  const OPERATOR_WORD =
    /^(?:return|typeof|instanceof|in|new|delete|void|throw|case|do|else|await|yield|extends)$/;
  const CONTROL_WORD = /^(?:if|while|for|with)$/;

  const names = new Set<string>();
  // open brackets, the keyword for the parenthesis of a control statement, and '`' for an open
  // template interpolation
  const nesting: string[] = [];
  let match: RegExpExecArray | null;
  let token: string;
  let previous = ';';
  // the previous token ends a value, so a slash divides and a function can't be an expression
  let isAfterValue = false;
  // the previous token is a keyword such as `if`, whose parentheses don't end a value
  let isAfterControl = false;
  // the previous token can end a `do...while`. A function can't be the body of a `while`, but it
  // can be the body of an `if`, and isn't declared at the top level then
  let isAfterWhile = false;

  const skip = (literal: RegExp) => {
    literal.lastIndex = match!.index + (literal === TEMPLATE_TEXT ? 1 : 0);
    const text = literal.exec(scriptContent);
    if (text) {
      TOKEN.lastIndex = literal.lastIndex;
    }
    return text && text[0];
  };

  while ((match = TOKEN.exec(scriptContent))) {
    token = match[0];
    if (/^(?:\/[/*]|<!--)/.test(token)) {
      continue;
    }

    if (match[1]) {
      if (
        !len(nesting) &&
        (isAfterValue || isAfterWhile || previous === ';') &&
        // a name that goes on with an escape, e.g. `b\u0061r`, is left out
        scriptContent[TOKEN.lastIndex] !== '\\' &&
        isFnName(match[2])
      ) {
        names.add(match[2]);
      }
      isAfterValue = false;
    } else if (token === '`' || (token === '}' && nesting[len(nesting) - 1] === '`')) {
      if (token === '}') {
        nesting.pop();
      }
      const text = skip(TEMPLATE_TEXT);
      if (!text) {
        return [];
      }
      isAfterValue = text.slice(-1) === '`';
      if (!isAfterValue) {
        nesting.push('`');
      }
    } else if (token === '/' && !isAfterValue) {
      isAfterValue = !!skip(REGEX_LITERAL);
    } else {
      let opening: string | undefined;
      if (/^[([{]$/.test(token)) {
        nesting.push(isAfterControl ? previous : token);
      } else if (/^[)\]}]$/.test(token) && !(opening = nesting.pop())) {
        return [];
      }
      isAfterWhile = opening === 'while';
      isAfterControl = CONTROL_WORD.test(token) && !/^[.#]$/.test(previous);
      isAfterValue =
        (/^(?:[)\]}'"]|\+\+|--)/.test(token) && !CONTROL_WORD.test(opening!)) ||
        (/^[\w$\x80-\uffff]/.test(token) &&
          (/^[.#]$/.test(previous) || !OPERATOR_WORD.test(token)));
    }
    previous = token;
  }
  return len(nesting) ? [] : Array.from(names);
};

// Like a browser, this defines the property: assigning one such as `status` would set it on the
// main thread's window. The script can have its own `Object`, so it's taken from a literal. A name
// found by mistake can be a `const` that isn't initialized yet, and reading it throws
const defineOnWindow = (fnName: string) =>
  `try{typeof ${fnName}=='function'&&({}).constructor.defineProperty(this,'${fnName}',` +
  `{value:${fnName},writable:true,enumerable:true,configurable:true})}catch(e){}`;

export const run = (env: WebWorkerEnvironment, scriptContent: string, scriptUrl?: string) => {
  env.$runWindowLoadEvent$ = 1;

  // First we want to replace all `this` symbols
  let sourceWithReplacedThis = replaceThisInSource(scriptContent, '(thi$(this)?window:this)');

  // Function declarations are hoisted, so they can be added to `window` before the script runs.
  // It has to be done inside of `with`, where a function is the script's own declaration
  const defineFns = getTopLevelFnNames(scriptContent)
    .filter((fnName) => !env.$reservedNames$.has(fnName))
    .map(defineOnWindow)
    .join(';');

  scriptContent =
    `with(this){${defineFns};${sourceWithReplacedThis.replace(
      /\/\/# so/g,
      '//Xso'
    )}\n;function thi$(t){return t===this}};${(webWorkerCtx.$config$.globalFns || [])
      .filter((globalFnName) => /[a-zA-Z_$][0-9a-zA-Z_$]*/.test(globalFnName))
      .map((g) => `(typeof ${g}=='function'&&(this.${g}=${g}))`)
      .join(';')};` + (scriptUrl ? '\n//# sourceURL=' + scriptUrl : '');

  if (!env.$isSameOrigin$) {
    scriptContent = scriptContent.replace(/.postMessage\(/g, `.postMessage('${env.$winId$}',`);
  }

  new Function(trustedType('createScript', scriptContent) as any).call(env.$window$);

  env.$runWindowLoadEvent$ = 0;
};

export const runStateLoadHandlers = (
  instance: WorkerInstance,
  type: StateProp,
  handlers?: EventHandler[]
) => {
  handlers = getInstanceStateValue(instance, type);
  if (handlers) {
    setTimeout(() => handlers!.map((cb) => cb({ type })));
  }
};

// fire the worker-side load/error handlers when a script loads on the main thread
export const forwardLoadEvents = (el: WorkerInstance, instance: WorkerInstance) => {
  callMethod(
    el,
    ['addEventListener'],
    ['load', () => runStateLoadHandlers(instance, StateProp.loadHandlers)],
    CallType.NonBlocking
  );
  callMethod(
    el,
    ['addEventListener'],
    ['error', () => runStateLoadHandlers(instance, StateProp.errorHandlers)],
    CallType.NonBlocking
  );
};

export const insertIframe = (winId: WinId, iframe: WorkerInstance) => {
  // an iframe element's instanceId is also
  // the winId of its contentWindow
  let i = 0;
  let type: string;
  let handlers: EventHandler[];

  let callback = () => {
    if (
      environments[winId] &&
      environments[winId].$isInitialized$ &&
      !environments[winId].$isLoading$
    ) {
      type = getInstanceStateValue<StateProp>(iframe, StateProp.loadErrorStatus)
        ? StateProp.errorHandlers
        : StateProp.loadHandlers;

      handlers = getInstanceStateValue<EventHandler[]>(iframe, type);
      if (handlers) {
        handlers.map((handler) => handler({ type }));
      }
    } else if (i++ > 2000) {
      handlers = getInstanceStateValue<EventHandler[]>(iframe, StateProp.errorHandlers);
      if (handlers) {
        handlers.map((handler) => handler({ type: StateProp.errorHandlers }));
      }
    } else {
      setTimeout(callback, 9);
    }
  };

  callback();
};

const resolveBaseLocation = (env: WebWorkerEnvironment, baseLocation?: Location) => {
  baseLocation = env.$location$;
  while (!baseLocation.host) {
    env = environments[env.$parentWinId$];
    baseLocation = env.$location$;
    if (env.$winId$ === env.$parentWinId$) {
      break;
    }
  }
  return baseLocation;
};

export const resolveToUrl = (
  env: WebWorkerEnvironment,
  url: string,
  type: ResolveUrlType | null,
  baseLocation?: Location,
  resolvedUrl?: URL,
  configResolvedUrl?: any
) => {
  baseLocation = resolveBaseLocation(env, baseLocation);

  resolvedUrl = new URL(url || '', env.$baseURI$ || (baseLocation as any));
  if (type && webWorkerCtx.$config$.resolveUrl) {
    configResolvedUrl = webWorkerCtx.$config$.resolveUrl!(resolvedUrl, baseLocation, type!);
    if (configResolvedUrl) {
      return configResolvedUrl;
    }
  }
  return resolvedUrl;
};

export const resolveUrl = (env: WebWorkerEnvironment, url: string, type: ResolveUrlType | null) =>
  resolveToUrl(env, url, type) + '';

export const resolveSendBeaconRequestParameters = (env: WebWorkerEnvironment, url: string) => {
  const baseLocation = resolveBaseLocation(env);
  const resolvedUrl = new URL(url || '', env.$baseURI$ || (baseLocation as any));
  if (webWorkerCtx.$config$.resolveSendBeaconRequestParameters) {
    const configResolvedParams = webWorkerCtx.$config$.resolveSendBeaconRequestParameters!(
      resolvedUrl,
      baseLocation
    );
    if (configResolvedParams) {
      return configResolvedParams;
    }
  }
  return {};
};

export const getPartytownScript = () =>
  `<script src="${partytownLibUrl('partytown.js?v=' + VERSION)}"></script>`;
