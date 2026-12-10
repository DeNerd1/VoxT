/**
 * WebSocket connection to the server, with automatic reconnect.
 *   const rt = new Realtime(); rt.on('incoming', msg => ...); rt.connect(); rt.send({type:'call', to: 5});
 * Special events: 'open', 'close' (connection state).
 */
export class Realtime {
    constructor() {
        this.handlers = {};
        this.ws = null;
        this.retry = 0;
        this.timer = null;
        this.pingTimer = null;
        this.stopped = false;
        this.connected = false;
    }

    on(type, fn) {
        (this.handlers[type] ||= []).push(fn);
        return this;
    }

    emit(type, msg) {
        (this.handlers[type] || []).forEach(fn => {
            try { fn(msg); } catch (e) { console.error(`Handler for "${type}" failed`, e); }
        });
    }

    connect() {
        this.stopped = false;
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${proto}//${location.host}/ws`);
        this.ws = ws;

        ws.onopen = () => {
            this.retry = 0;
            this.connected = true;
            this.emit('open');
            clearInterval(this.pingTimer);
            this.pingTimer = setInterval(() => this.send({ type: 'ping' }), 20000);
        };
        ws.onmessage = (ev) => {
            let msg;
            try { msg = JSON.parse(ev.data); } catch { return; }
            if (msg && msg.type) this.emit(msg.type, msg);
        };
        ws.onclose = () => {
            clearInterval(this.pingTimer);
            const was = this.connected;
            this.connected = false;
            if (this.ws === ws) this.ws = null;
            if (was || this.retry === 0) this.emit('close');
            if (!this.stopped) {
                const delay = Math.min(15000, 500 * 2 ** this.retry++);
                this.timer = setTimeout(() => this.connect(), delay);
            }
        };
        ws.onerror = () => { /* onclose follows */ };
    }

    send(obj) {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify(obj));
            return true;
        }
        return false;
    }

    close() {
        this.stopped = true;
        clearTimeout(this.timer);
        this.ws?.close();
    }
}
