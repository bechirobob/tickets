import { Socket } from 'node:net';

function loopback(host) {
  return host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const [target, host] = Array.isArray(args[0]) ? args[0] : args;
  const allowed = typeof target === 'object' && target !== null
    ? !target.path && loopback(target.host ?? target.hostname)
    : (typeof target === 'number' || /^\d+$/.test(String(target))) && loopback(host);
  if (!allowed) throw new Error('Preview outbound connections are limited to numeric loopback hosts.');
  return Reflect.apply(connect, this, args);
};

const fetchLocal = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!(url.protocol === 'http:' || url.protocol === 'https:') || !loopback(url.hostname)) {
    throw new Error('Preview fetch is limited to loopback.');
  }
  return fetchLocal(input, { ...init, redirect: 'error' });
};
