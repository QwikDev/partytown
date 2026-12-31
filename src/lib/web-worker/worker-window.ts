import { addStorageApi } from './worker-storage';
import {
  type ApplyPath,
  CallType,
  type InstanceId,
  InterfaceType,
  NodeName,
  type WebWorkerEnvironment,
  WinDocId,
  type WinId,
  type WorkerInstance,
  type WorkerNode,
  type WorkerNodeConstructors,
  type WorkerWindow,
} from '../types';
import {
  ABOUT_BLANK,
  ApplyPathKey,
  commaSplit,
  environments,
  eventTargetMethods,
  InstanceDataKey,
  InstanceIdKey,
  InstanceStateKey,
  NamespaceKey,
  postMessages,
  webWorkerCtx,
  webWorkerInstances,
  WinIdKey,
} from './worker-constants';
import { createCustomElementRegistry } from './worker-custom-elements';
import {
  cachedDimensionMethods,
  cachedDimensionProps,
  cachedProps,
  definePrototypeNodeType,
  getOrCreateNodeInstance,
} from './worker-constructors';
import { callMethod, constructGlobal, getter, setter } from './worker-proxy';
import { createCSSStyleDeclarationCstr } from './worker-css-style-declaration';
import { createCSS, createCSSStyleSheetConstructor } from './worker-style';
import { createImageConstructor } from './worker-image';
import { createNavigator } from './worker-navigator';
import { createNodeCstr } from './worker-node';
import { createPerformanceConstructor } from './worker-performance';
import {
  debug,
  defineConstructorName,
  defineProperty,
  definePrototypeProperty,
  definePrototypeValue,
  getConstructorName,
  len,
  randomId,
  trustedType,
} from '../utils';
import {
  getInstanceStateValue,
  hasInstanceStateValue,
  setInstanceStateValue,
} from './worker-state';
import { getInitWindowMedia, htmlMedia, windowMediaConstructors } from './worker-media';
import { logWorker, normalizedWinId } from '../log';
import {
  patchDocument,
  patchDocumentElementChild,
  patchDocumentFragment,
  patchHTMLHtmlElement,
} from './worker-document';
import { patchElement } from './worker-element';
import { patchHTMLAnchorElement } from './worker-anchor';
import { patchHTMLFormElement } from './worker-form';
import { patchHTMLIFrameElement } from './worker-iframe';
import { patchHTMLScriptElement } from './worker-script';
import { patchSvgElement } from './worker-svg';
import { resolveUrl } from './worker-exec';
import { createNodeListCstr } from './worker-serialization';
import { createNamedNodeMapCstr } from './worker-named-node-map';

export const createWindow = (
  $winId$: WinId,
  $parentWinId$: WinId,
  url: string,
  $visibilityState$?: string,
  isIframeWindow?: boolean,
  isDocumentImplementation?: boolean
) => {
  let cstrInstanceId: InstanceId | undefined;
  let cstrNodeName: string | undefined;
  let cstrNamespace: string | undefined;
  let cstrPrevInstance: WorkerNode | undefined;

  // tag names of the classes registered with customElements.define()
  const customElementTags = new Map<any, string>();

  // base class all Nodes/Elements/Global Constructors will extend
  const WorkerBase = class implements WorkerInstance {
    [WinIdKey]: WinId;
    [InstanceIdKey]: InstanceId;
    [ApplyPathKey]: string[];
    [InstanceDataKey]: any;
    [NamespaceKey]: string | undefined;
    [InstanceStateKey]: { [key: string]: any };

    constructor(
      winId?: WinId,
      instanceId?: InstanceId,
      applyPath?: ApplyPath,
      instanceData?: any,
      namespace?: string
    ) {
      const customTag = !cstrInstanceId && customElementTags.get(new.target);
      if (customTag) {
        // `new MyElement()`: any arguments are the element's own
        winId = applyPath = instanceData = namespace = undefined;
        instanceId = randomId();
        cstrNodeName = customTag;
      }
      this[WinIdKey] = winId || $winId$;
      this[InstanceIdKey] = instanceId || cstrInstanceId || randomId();
      this[ApplyPathKey] = applyPath || [];
      this[InstanceDataKey] = instanceData || cstrNodeName;
      this[NamespaceKey] = namespace || cstrNamespace;
      this[InstanceStateKey] = {};
      if (cstrPrevInstance) {
        // a clone gets its own copy, without the listeners and objects bound to the original
        Object.entries(cstrPrevInstance[InstanceStateKey]).map(
          ([key, value]) => typeof value === 'string' && setInstanceStateValue(this, key, value)
        );
      }
      cstrInstanceId = cstrNodeName = cstrNamespace = cstrPrevInstance = undefined;

      if (customTag) {
        // same as document.createElement(), the page has to create the element too
        webWorkerInstances.set(instanceId!, this as any);
        callMethod(
          env.$document$ as any,
          ['createElement'],
          [customTag],
          CallType.NonBlocking,
          instanceId
        );
      }
    }
  };

  const WorkerLocation = defineConstructorName(
    class extends URL {
      assign() {
        logWorker(`location.assign(), noop`);
      }
      reload() {
        logWorker(`location.reload(), noop`);
      }
      replace() {
        logWorker(`location.replace(), noop`);
      }
    },
    'Location'
  );

  const $location$ = new WorkerLocation(url);
  const $isSameOrigin$ =
    $location$.origin === webWorkerCtx.$origin$ || $location$.origin === ABOUT_BLANK;

  const $isTopWindow$ = $parentWinId$ === $winId$;

  const env: WebWorkerEnvironment = {} as any;

  const getChildEnvs = () => {
    let childEnv: WebWorkerEnvironment[] = [];
    let envWinId: string;
    let otherEnv: WebWorkerEnvironment;
    for (envWinId in environments) {
      otherEnv = environments[envWinId];
      if (otherEnv.$parentWinId$ === $winId$ && !otherEnv.$isTopWindow$) {
        childEnv.push(otherEnv);
      }
    }
    return childEnv;
  };

  // window global eveything will live within
  const WorkerWindow = defineConstructorName(
    class extends WorkerBase implements WorkerWindow {
      constructor() {
        super($winId$, $winId$);

        let win: WorkerWindow = this;
        let value: any;
        let historyState: any;
        let hasInitializedMedia = 0;

        let initWindowMedia = () => {
          if (!hasInitializedMedia) {
            getInitWindowMedia()(
              WorkerBase,
              WorkerEventTargetProxy,
              env,
              win,
              windowMediaConstructors
            );
            hasInitializedMedia = 1;
          }
        };

        let nodeCstrs: WorkerNodeConstructors = {};
        let $createNode$ = (
          nodeName: string,
          instanceId: InstanceId,
          namespace?: string,
          prevInstance?: WorkerNode
        ): WorkerNode => {
          if (htmlMedia.includes(nodeName)) {
            initWindowMedia();
          }
          const NodeCstr = nodeCstrs[nodeName]
            ? nodeCstrs[nodeName]
            : nodeName.includes('-')
              ? nodeCstrs.UNKNOWN
              : nodeCstrs.I;

          cstrInstanceId = instanceId;
          cstrNodeName = nodeName;
          cstrNamespace = namespace;
          cstrPrevInstance = prevInstance;
          return new NodeCstr() as any;
        };

        win.Window = WorkerWindow;
        win.name = name + (debug ? `${normalizedWinId($winId$)} (${$winId$})` : ($winId$ as any));

        createNodeCstr(win, env, WorkerBase);
        createNodeListCstr(win);
        createNamedNodeMapCstr(win, WorkerBase);
        createCSSStyleDeclarationCstr(win, WorkerBase, 'CSSStyleDeclaration');
        createPerformanceConstructor(win, WorkerBase, 'Performance');
        createCustomElementRegistry(win, nodeCstrs, customElementTags);

        // define all of the global constructors that should live on window
        webWorkerCtx.$interfaces$.map(
          ([cstrName, superCstrName, members, interfaceType, nodeName]) => {
            const SuperCstr = TrapConstructors[cstrName]
              ? WorkerTrapProxy
              : superCstrName === 'EventTarget'
                ? WorkerEventTargetProxy
                : superCstrName === 'Object'
                  ? WorkerBase
                  : win[superCstrName];

            const Cstr = (win[cstrName] = defineConstructorName(
              interfaceType === InterfaceType.EnvGlobalConstructor
                ? class extends WorkerBase {
                    // create the constructor and set as a prop on window
                    constructor(...args: any[]) {
                      super();
                      constructGlobal(this, cstrName, args);
                    }
                  }
                : win[cstrName] || class extends SuperCstr {},
              cstrName
            ));

            if (nodeName) {
              // this is a node name, such as #text or an element's tagname, like all caps DIV
              nodeCstrs[nodeName] = Cstr;
            }

            members.map(([memberName, memberType, staticValue]) => {
              if (!(memberName in Cstr.prototype) && !(memberName in SuperCstr.prototype)) {
                // member not already in the constructor's prototype
                if (typeof memberType === 'string') {
                  definePrototypeProperty(Cstr, memberName, {
                    get(this: WorkerInstance) {
                      if (!hasInstanceStateValue(this, memberName)) {
                        const instanceId = this[InstanceIdKey];
                        const applyPath = [...this[ApplyPathKey], memberName];
                        const PropCstr: typeof WorkerBase = win[memberType];

                        if (PropCstr && PropCstr.prototype instanceof WorkerBase) {
                          setInstanceStateValue(
                            this,
                            memberName,
                            new PropCstr($winId$, instanceId, applyPath)
                          );
                        } else if (PropCstr && memberName in self) {
                          // a class partytown does not emulate is the worker's own, which
                          // can't be constructed: use the worker's own object, e.g. caches
                          setInstanceStateValue(this, memberName, (self as any)[memberName]);
                        }
                      }
                      return getInstanceStateValue(this, memberName);
                    },
                    set(this: WorkerInstance, value) {
                      setInstanceStateValue(this, memberName, value);
                    },
                  });
                } else {
                  // interface type
                  if (memberType === InterfaceType.Function) {
                    // method that should access main
                    definePrototypeValue(Cstr, memberName, function (this: Node, ...args: any[]) {
                      // scripts can call methods unbound, e.g. `var f = win.fn; f()`,
                      // native window functions tolerate that, so fall back to the window
                      return callMethod(this || (win as any), [memberName], args);
                    });
                  } else if (memberType > 0) {
                    // property
                    if (staticValue !== undefined) {
                      // static property that doesn't change
                      // and no need to access main
                      definePrototypeValue(Cstr, memberName, staticValue);
                    } else {
                      // property getter/setter that should access main
                      definePrototypeProperty(Cstr, memberName, {
                        get(this: WorkerNode) {
                          return getter(this, [memberName]);
                        },
                        set(this: WorkerNode, value) {
                          return setter(this, [memberName], value);
                        },
                      });
                    }
                  }
                }
              }
            });
          }
        );

        // we already assigned the same prototypes found on the main thread's Window
        // to the worker's Window, but actually it assigned a few that are already on
        // the web worker's global we can use instead. So manually set which web worker
        // globals we can reuse, instead of calling the main access.
        // These same window properties will be assigned to the window instance
        // when Window is constructed, and these won't make calls to the main thread.
        commaSplit(
          'atob,btoa,crypto,indexedDB,setTimeout,setInterval,clearTimeout,clearInterval'
        ).map((globalName) => {
          delete (WorkerWindow as any).prototype[globalName];

          if (!(globalName in win)) {
            // global properties already in the web worker global
            value = (self as any)[globalName];
            if (value != null) {
              // function examples: atob(), fetch()
              // object examples: crypto, indexedDB
              // boolean examples: isSecureContext, crossOriginIsolated
              win[globalName] =
                typeof value === 'function' && !value.toString().startsWith('class')
                  ? value.bind(self)
                  : value;
            }
          }
        });

        // assign web worker global properties to the environment window
        // window.Promise = self.Promise
        Object.getOwnPropertyNames(self).map((globalName) => {
          if (!(globalName in win)) {
            win[globalName] = (self as any)[globalName];
          }
        });

        windowMediaConstructors.map((cstrName) =>
          defineProperty(win, cstrName, {
            get() {
              // lazy load media constructors if called, replacing this getter
              initWindowMedia();
              return win[cstrName];
            },
          })
        );

        if ('trustedTypes' in (self as any)) {
          // https://developer.mozilla.org/en-US/docs/Web/API/Trusted_Types_API
          win.trustedTypes = (self as any).trustedTypes;
        }

        // patch this window's global constructors with some additional props
        patchElement(win.Element, win.HTMLElement);
        patchDocument(win.Document, env, isDocumentImplementation);
        patchDocumentFragment(win.DocumentFragment);
        patchHTMLAnchorElement(win.HTMLAnchorElement, env);
        // every node has a no-op href so scripts walking up the tree don't access main; link
        // and base elements have a real one, e.g. a stylesheet a consent tool adds
        [win.HTMLLinkElement, win.HTMLBaseElement].map(
          (Cstr) =>
            Cstr &&
            definePrototypeProperty(Cstr, 'href', {
              get(this: WorkerNode) {
                return getter(this, ['href']);
              },
              set(this: WorkerNode, value: string) {
                setter(this, ['href'], value);
              },
            })
        );
        patchHTMLFormElement(win.HTMLFormElement);
        patchHTMLIFrameElement(win.HTMLIFrameElement, env);
        patchHTMLScriptElement(win.HTMLScriptElement, env);
        patchSvgElement(win.SVGGraphicsElement);
        patchDocumentElementChild(win.HTMLHeadElement, env);
        patchDocumentElementChild(win.HTMLBodyElement, env);
        patchHTMLHtmlElement(win.HTMLHtmlElement, env);
        createCSSStyleSheetConstructor(win, 'CSSStyleSheet');
        createCSSStyleSheetConstructor(win, 'CSSMediaRule');
        createCSS(win);

        definePrototypeNodeType(win.Comment, 8);
        definePrototypeNodeType(win.DocumentType, 10);

        Object.assign(env, {
          $winId$,
          $parentWinId$,
          $window$: new Proxy(win, {
            get: (win, propName: any) => {
              // only digit names are frame indexes, !isNaN would
              // also swallow names like 'Infinity' (#389)
              if (typeof propName === 'string' && /^\d+$/.test(propName)) {
                // https://developer.mozilla.org/en-US/docs/Web/API/Window/frames
                let frame = getChildEnvs()[propName as any];
                return frame ? frame.$window$ : undefined;
              } else if (webWorkerCtx.$config$.mainWindowAccessors?.includes(propName)) {
                return getter(this, [propName]);
              } else {
                return win[propName];
              }
            },
            has: (target, prop) =>
              // Check if property exists on the window object
              // This is used by the 'in' operator (e.g., "propertyName" in window)
              // When strictProxyHas is enabled, use accurate Reflect.has() behavior
              // Otherwise, always return true for backwards compatibility
              // 'webkit' is always accurate: gtag does `'webkit' in window && window.webkit.messageHandlers` (#812)
              webWorkerCtx.$config$.strictProxyHas || prop === 'webkit'
                ? Reflect.has(target, prop)
                : true,
          }) as any,
          $document$: $createNode$(NodeName.Document, $winId$ + '.' + WinDocId.document) as any,
          $documentElement$: $createNode$(
            NodeName.DocumentElement,
            $winId$ + '.' + WinDocId.documentElement
          ) as any,
          $head$: $createNode$(NodeName.Head, $winId$ + '.' + WinDocId.head) as any,
          $body$: $createNode$(NodeName.Body, $winId$ + '.' + WinDocId.body) as any,
          $location$,
          $visibilityState$,
          $isSameOrigin$,
          $isTopWindow$,
          $createNode$,
        });

        // so a reference to one of these coming from the main thread is the same object
        [env.$document$, env.$documentElement$, env.$head$, env.$body$].map((node: any) =>
          webWorkerInstances.set(node[InstanceIdKey], node)
        );

        // requestAnimationFrame() is provided by Chrome in a web worker, but not Safari
        win.requestAnimationFrame = (cb: (ts: number) => void) =>
          setTimeout(() => cb(performance.now()), 9);
        win.cancelAnimationFrame = (id: number) => clearTimeout(id);

        // ensure requestIdleCallback() happens in the worker and doesn't call to main
        // it's also not provided by Safari
        win.requestIdleCallback = (
          cb: (opts: { didTimeout: boolean; timeRemaining: () => number }) => void,
          start?: number
        ) => {
          start = Date.now();
          return setTimeout(
            () =>
              cb({
                didTimeout: false,
                timeRemaining: () => Math.max(0, 50 - (Date.now() - start!)),
              }),
            1
          );
        };
        win.cancelIdleCallback = (id: number) => clearTimeout(id);

        // add storage APIs to the window
        addStorageApi(win, 'localStorage', env);
        addStorageApi(win, 'sessionStorage', env);

        if (!$isSameOrigin$) {
          win.indexeddb = undefined;
        }

        if (isIframeWindow) {
          historyState = {};
          win.history = {
            pushState(stateObj: any) {
              historyState = stateObj;
            },
            replaceState(stateObj: any) {
              historyState = stateObj;
            },
            get state() {
              return historyState;
            },
            length: 0,
          };
          win.indexeddb = undefined;
        } else {
          const originalPushState: Window['history']['pushState'] = win.history.pushState.bind(
            win.history
          );
          const originalReplaceState: Window['history']['replaceState'] =
            win.history.replaceState.bind(win.history);

          win.history.pushState = (stateObj: any, _: string, newUrl?: string) => {
            if (env.$propagateHistoryChange$ !== false) {
              originalPushState(stateObj, _, newUrl);
            }
          };
          win.history.replaceState = (stateObj: any, _: string, newUrl?: string) => {
            if (env.$propagateHistoryChange$ !== false) {
              originalReplaceState(stateObj, _, newUrl);
            }
          };
        }

        win.Worker = undefined;

        if ($location$.href.includes('gtm_debug=')) {
          // bridge GTM's debug queue to the main thread, where the debug
          // bootstrap runs (it has no CORS headers so it can't run in the
          // worker), used by GTM's Tag Assistant preview
          const queueKey = 'google.tagmanager.debugui2.queue';
          let localQueue: any[] | undefined;
          let flushTimer: any;
          let flushAttempts = 0;
          const forwardItem = (item: any) =>
            callMethod(win, [queueKey, 'push'], [item], CallType.NonBlocking);
          const flush = () => {
            if (++flushAttempts > 100) {
              // the main thread bootstrap never created the queue, give up
              clearInterval(flushTimer);
            } else if (getter(win, [queueKey]) != null) {
              clearInterval(flushTimer);
              localQueue!.splice(0).map(forwardItem);
              localQueue!.push = ((item: any) => forwardItem(item)) as any;
            }
          };
          defineProperty(win, queueKey, {
            // gtm.js only loads the debug bootstrap when the queue is undefined
            get: () => localQueue,
            set: (v) => {
              if (!localQueue) {
                localQueue = v || [];
                // wait for the main thread bootstrap to create the real queue
                flushTimer = setInterval(flush, 100);
              }
            },
          });
        }
      }

      addEventListener = (...args: any[]) => {
        if (args[0] === 'load') {
          if (env.$runWindowLoadEvent$) {
            setTimeout(() => args[1]({ type: 'load' }));
          }
        } else {
          callMethod(this, ['addEventListener'], args, CallType.NonBlocking);
        }
      };

      get body() {
        return env.$body$;
      }

      get document() {
        return env.$document$;
      }

      get documentElement() {
        return env.$documentElement$;
      }

      // Indirect eval, e.g. `window.eval(code)` as ad libraries run downloaded tags, must run
      // in this window's scope like any Partytown script, not in the worker's global scope,
      // which has no `window`, `document` or the page's globals. Like native eval, it returns
      // the code's completion value and passes anything but a string through.
      eval(code: any) {
        return typeof code === 'string'
          ? new Function(
              trustedType('createScript', `with(this){return eval(${JSON.stringify(code)})}`) as any
            ).call(env.$window$)
          : code;
      }

      // scripts run in `with(window){...}`: keep a bare `eval(...)` the native direct eval,
      // which sees the script's local variables, instead of resolving to `window.eval`
      get [Symbol.unscopables]() {
        return { eval: true };
      }

      fetch(input: string | URL | Request, init: any) {
        if (typeof input === 'string' || input instanceof URL) {
          return fetch(resolveUrl(env, String(input), 'fetch'), init);
        }
        // a Request keeps its method, headers, body and credentials, only its URL is resolved,
        // e.g. prebid's bid requests are POST Requests. Its body is read first: passed on as a
        // stream it would need HTTP/2.
        const request = input;
        const url = resolveUrl(env, request.url, 'fetch');
        return (request.body ? request.blob() : Promise.resolve(undefined)).then((body) =>
          fetch(
            url,
            Object.assign(
              {
                method: request.method,
                headers: request.headers,
                body,
                mode: request.mode,
                credentials: request.credentials,
                cache: request.cache,
                redirect: request.redirect,
                referrerPolicy: request.referrerPolicy,
                integrity: request.integrity,
                keepalive: request.keepalive,
                signal: request.signal,
              },
              init
            )
          )
        );
      }

      get frames() {
        // this is actually just the window, which is what handles "length" and window[0]
        // https://developer.mozilla.org/en-US/docs/Web/API/Window/frames
        return env.$window$;
      }

      get frameElement() {
        if ($isTopWindow$) {
          // this is the top window, not in an iframe
          return null;
        } else {
          // the winId of an iframe's window is the same
          // as the instanceId of the containing iframe element
          return getOrCreateNodeInstance($parentWinId$, $winId$, NodeName.IFrame);
        }
      }

      get globalThis() {
        return env.$window$;
      }

      get head() {
        return env.$head$;
      }

      get length() {
        // https://developer.mozilla.org/en-US/docs/Web/API/Window/length
        return getChildEnvs().length;
      }

      get location() {
        return $location$;
      }
      set location(loc: any) {
        $location$.href = loc + '';
      }

      get Image() {
        return createImageConstructor(env);
      }

      get navigator() {
        return createNavigator(env);
      }

      get origin() {
        return $location$.origin;
      }
      set origin(_) {}

      get opener(): any {
        // reading the opener from main returns null when there isn't one
        if (getter(this, ['opener']) == null) {
          return null;
        }
        const win = this;
        // a small remote reference, so debug tools like Tag Assistant can
        // postMessage their opener window from the worker. The same object is
        // always returned so identity checks like event.source === opener work
        return ((env as any).$openerRef$ = (env as any).$openerRef$ || {
          closed: false,
          postMessage: (...args: any[]) =>
            callMethod(win, ['opener', 'postMessage'], args, CallType.NonBlocking),
        });
      }

      get parent(): any {
        for (let envWinId in environments) {
          if (environments[envWinId].$winId$ === $parentWinId$) {
            return environments[envWinId].$window$;
          }
        }
        return env.$window$;
      }

      postMessage(...args: any[]) {
        if (environments[args[0]]) {
          if (len(postMessages) > 50) {
            postMessages.splice(0, 5);
          }
          postMessages.push({
            $winId$: args[0],
            $data$: JSON.stringify(args[1]),
          });
          args = args.slice(1);
        }
        if (!$isTopWindow$) {
          // the main thread may have no partytown window for an iframe (one the browser loaded
          // itself, e.g. a consent store, or an about:blank ad frame), but it has the iframe
          // element: post to that element's real window
          callMethod(
            getOrCreateNodeInstance($parentWinId$, $winId$, NodeName.IFrame),
            ['contentWindow', 'postMessage'],
            args,
            CallType.NonBlockingNoSideEffect
          );
          return;
        }
        callMethod(this, ['postMessage'], args, CallType.NonBlockingNoSideEffect);
      }

      get self() {
        return env.$window$;
      }

      get top(): any {
        for (let envWinId in environments) {
          if (environments[envWinId].$isTopWindow$) {
            return environments[envWinId].$window$;
          }
        }
        return env.$window$;
      }

      get window() {
        return env.$window$;
      }

      get XMLHttpRequest() {
        const Xhr = XMLHttpRequest;
        const str = String(Xhr);
        const ExtendedXhr = defineConstructorName(
          class extends Xhr {
            open(...args: any[]) {
              args[1] = resolveUrl(env, args[1], 'xhr');
              (super.open as any)(...args);
            }
            set withCredentials(_: boolean) {
              if (webWorkerCtx.$config$.allowXhrCredentials) {
                super.withCredentials = _;
              }
            }
            toString() {
              return str;
            }
          },
          getConstructorName(Xhr)
        );
        ExtendedXhr.prototype.constructor.toString = () => str;
        return ExtendedXhr;
      }
    },
    'Window'
  );

  // extends WorkerBase, but also a proxy so certain constructors like style.color work
  const WorkerTrapProxy = class extends WorkerBase {
    constructor(winId: WinId, instanceId: InstanceId, applyPath?: ApplyPath, nodeName?: string) {
      super(winId, instanceId, applyPath, nodeName);

      return new Proxy(this, {
        get(instance, propName) {
          return getter(instance, [propName]);
        },
        set(instance, propName, propValue) {
          setter(instance, [propName], propValue);
          return true;
        },
      });
    }
  };

  const WorkerEventTargetProxy = class extends WorkerBase {};
  eventTargetMethods.map(
    (methodName) =>
      ((WorkerEventTargetProxy as any).prototype[methodName] = function (...args: any[]) {
        return callMethod(this, [methodName], args, CallType.NonBlocking);
      })
  );

  cachedProps(WorkerWindow, 'devicePixelRatio');
  cachedDimensionProps(WorkerWindow);
  cachedDimensionMethods(WorkerWindow, ['getComputedStyle']);

  new WorkerWindow();

  // DOM classes and other globals Partytown itself reads from the window, and the ones a browser
  // doesn't let a function replace
  env.$reservedNames$ = new Set([
    ...commaSplit('window,document,location,top'),
    ...Object.getOwnPropertyNames(env.$window$),
  ]);

  return env;
};

// Trap Constructors are ones where all properties have
// proxy traps, such as dataset.name
const TrapConstructors: { [cstrName: string]: 1 } = {
  DOMStringMap: 1,
  NamedNodeMap: 1,
};
