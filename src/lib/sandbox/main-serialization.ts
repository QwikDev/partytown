import {
  getConstructorName,
  getNodeName,
  isValidMemberName,
  len,
  randomId,
  startsWith,
} from '../utils';
import { getInstance, getAndSetInstanceId, getNodeId, getPageFrame } from './main-instances';
import { mainRefs } from './main-constants';
import {
  type PartytownWebWorker,
  type SerializedCSSRule,
  type SerializedInstance,
  type SerializedObject,
  type SerializedRefTransferData,
  type SerializedTransfer,
  SerializedType,
  type WinId,
  WorkerMessageType,
} from '../types';

export const serializeForWorker = (
  $winId$: WinId,
  value: any,
  added?: Set<any>,
  type?: string,
  cstrName?: string,
  prevInstanceId?: string
): SerializedTransfer | undefined => {
  if (value !== undefined && (type = typeof value)) {
    if (type === 'string' || type === 'number' || type === 'boolean' || value == null) {
      return [SerializedType.Primitive, value];
    } else if (type === 'function') {
      return [SerializedType.Function];
    } else if ((added = added || new Set()) && Array.isArray(value)) {
      if (added.has(value)) {
        return [SerializedType.Array, []];
      } else {
        return (
          added.add(value) && [
            SerializedType.Array,
            value.map((v) => serializeForWorker($winId$, v, added)),
          ]
        );
      }
    } else if (type === 'object') {
      if (serializedValueIsError(value)) {
        return [
          SerializedType.Error,
          {
            name: value.name,
            message: value.message,
            stack: value.stack,
          },
        ];
      } else if ((cstrName = getConstructorName(value)) === '') {
        // error reading this object, probably "DOMException: Blocked from accessing a cross-origin frame."
        return [SerializedType.Object, {}];
      } else if (cstrName === 'Window') {
        return [SerializedType.Instance, [$winId$, $winId$]];
      } else if (
        cstrName === 'Object' &&
        Object.prototype.toString.call(value) === '[object Arguments]'
      ) {
        if (added.has(value)) {
          return [SerializedType.Arguments, []];
        }
        added.add(value);
        return [
          SerializedType.Arguments,
          Array.from(value).map((v) => serializeForWorker($winId$, v, added)),
        ];
      } else if (cstrName === 'HTMLCollection' || cstrName === 'NodeList') {
        return [
          SerializedType.NodeList,
          Array.from(value).map((v) => serializeForWorker($winId$, v, added)![1]) as any,
        ];
      } else if (cstrName.endsWith('Event')) {
        const serializedEvent = serializeObjectForWorker($winId$, value, added);
        if (serializedEvent.path === undefined && typeof value.composedPath === 'function') {
          serializedEvent.path = serializeForWorker($winId$, value.composedPath(), added);
        }
        return [SerializedType.Event, serializedEvent];
      } else if (cstrName === 'CSSRuleList') {
        return [SerializedType.CSSRuleList, Array.from(value).map(serializeCssRuleForWorker)];
      } else if (startsWith(cstrName, 'CSS') && cstrName.endsWith('Rule')) {
        return [SerializedType.CSSRule, serializeCssRuleForWorker(value)];
      } else if (cstrName === 'CSSStyleDeclaration') {
        return [
          SerializedType.CSSStyleDeclaration,
          serializeObjectForWorker($winId$, value, added),
        ];
      } else if (cstrName === 'Date' && Object.prototype.toString.call(value) === '[object Date]') {
        return [SerializedType.Date, (value as Date).getTime()];
      } else if (cstrName === 'Attr') {
        return [SerializedType.Attr, [(value as Attr).name, (value as Attr).value]];
      } else if (value.nodeType) {
        return [
          SerializedType.Instance,
          [$winId$, getNodeId($winId$, value), getNodeName(value), prevInstanceId],
        ];
      } else {
        return [SerializedType.Object, serializeObjectForWorker($winId$, value, added, true, true)];
      }
    } else {
      return;
    }
  } else {
    return value;
  }
};

const messagePortKeys: [any, string][] = [];
const keepMessagePort = (winId: WinId, port: any, win?: any, key?: string) => {
  key = '_pt_port_' + randomId();
  // kept on the window the message is for, which the worker posts through: the page or an iframe
  (win = getInstance(winId, winId))[key] = port;
  // only the latest ports are kept: a reply comes right after its message
  if (messagePortKeys.push([win, key]) > 100) {
    [win, key] = messagePortKeys.shift()!;
    delete win[key!];
  }
  return key;
};

const serializeObjectForWorker = (
  winId: WinId,
  obj: any,
  added: Set<any>,
  includeFunctions?: boolean,
  includeEmptyStrings?: boolean,
  serializedObj?: SerializedObject,
  propName?: string,
  propValue?: any,
  frameElm?: any
) => {
  serializedObj = {};
  if (!added.has(obj)) {
    added.add(obj);
    for (propName in obj) {
      // underscore-prefixed members are serialized too (e.g. wp.i18n.__),
      // only partytown internals (_pt*) are excluded
      if (
        isValidMemberName(propName) ||
        (startsWith(propName, '_') && !startsWith(propName, '_pt'))
      ) {
        if (propName === 'path' && getConstructorName(obj).endsWith('Event')) {
          propValue = obj.composedPath();
        } else if (
          propName === 'source' &&
          obj[propName] != null &&
          // this code runs in the sandbox iframe, the page is its parent
          obj[propName] === (window as any).parent?.opener
        ) {
          // mark message events sent by the opener window, so the worker can
          // give them a source that replies to the real opener (Tag Assistant)
          propValue = '_pt_opener_';
        } else if (
          propName === 'source' &&
          obj[propName] != null &&
          (frameElm = getPageFrame(obj.source))
        ) {
          // a message from one of the page's iframes, e.g. an ad asking for consent: the worker
          // gives it a source that replies to that iframe's window
          propValue = '_pt_frame_' + getAndSetInstanceId(frameElm);
        } else if (propName === 'ports' && len(obj[propName] || [])) {
          // a message's MessagePorts can't be reached by a path from the window, so keep them
          // on it under a key the worker posts through, e.g. a creative's reply channel
          propValue = Array.from(obj[propName]).map((port) => keepMessagePort(winId, port));
        } else {
          propValue = obj[propName];
        }
        if (includeFunctions || typeof propValue !== 'function') {
          if (includeEmptyStrings || propValue !== '') {
            serializedObj[propName] = serializeForWorker(winId, propValue, added);
          }
        }
      }
    }
  }
  return serializedObj;
};

const serializeCssRuleForWorker = (cssRule: any) => {
  let obj: SerializedCSSRule = {};
  let key: string;
  for (key in cssRule) {
    if (validCssRuleProps.includes(key)) {
      obj[key] = String(cssRule[key]);
    }
  }
  return obj;
};
let ErrorObject: any = Error;
const serializedValueIsError = (value: any) => {
  ErrorObject = (window.top as any)?.Error || ErrorObject;
  return value instanceof ErrorObject;
};

export const deserializeFromWorker = (
  worker: PartytownWebWorker,
  serializedTransfer: SerializedTransfer | undefined,
  serializedType?: SerializedType,
  serializedValue?: any
): any => {
  if (serializedTransfer) {
    serializedType = serializedTransfer[0];
    serializedValue = serializedTransfer[1];

    if (serializedType === SerializedType.Primitive) {
      return serializedValue;
    } else if (serializedType === SerializedType.Ref) {
      return deserializeRefFromWorker(worker, serializedValue);
    } else if (serializedType === SerializedType.Array) {
      return (serializedValue as SerializedTransfer[]).map((v) => deserializeFromWorker(worker, v));
    } else if (serializedType === SerializedType.Instance) {
      return getInstance(
        (serializedValue as SerializedInstance)[0],
        (serializedValue as SerializedInstance)[1]
      );
    } else if (serializedType === SerializedType.Event) {
      return constructEvent(deserializeObjectFromWorker(worker, serializedValue));
    } else if (serializedType === SerializedType.Object) {
      return deserializeObjectFromWorker(worker, serializedValue);
    } else if (serializedType === SerializedType.Date) {
      // an invalid date's NaN arrives as null through the sync messenger's JSON
      return new Date(serializedValue ?? NaN);
    } else if (serializedType === SerializedType.ArrayBuffer) {
      return serializedValue;
    } else if (serializedType === SerializedType.ArrayBufferView) {
      return new (window as any)[serializedTransfer[2]!](serializedValue);
    } else {
      return;
    }
  } else {
    // improve minification
    return;
  }
};

const deserializeRefFromWorker = (
  worker: PartytownWebWorker,
  { $winId$, $instanceId$, $refId$ }: SerializedRefTransferData,
  ref?: any
) => {
  ref = mainRefs.get($refId$);

  if (!ref) {
    ref = function (this: any, ...args: any[]) {
      worker.postMessage([
        WorkerMessageType.RefHandlerCallback,
        {
          $winId$,
          $instanceId$,
          $refId$,
          $thisArg$: serializeForWorker($winId$, this),
          $args$: serializeForWorker($winId$, args),
        },
      ]);
    };
    mainRefs.set($refId$, ref);
  }

  return ref;
};

const constructEvent = (eventProps: any) =>
  new ('detail' in eventProps ? CustomEvent : Event)(eventProps.type, eventProps);

const deserializeObjectFromWorker = (
  worker: PartytownWebWorker,
  serializedValue: any,
  obj?: any,
  key?: string
) => {
  obj = {};
  for (key in serializedValue) {
    obj[key] = deserializeFromWorker(worker, serializedValue[key]);
  }
  return obj;
};

const validCssRuleProps =
  'cssText,selectorText,href,media,namespaceURI,prefix,name,conditionText'.split(',');
