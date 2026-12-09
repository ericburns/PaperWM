import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import { Utils } from './imports.js';

let pointerWatcher = null;

/**
 * Return a pointer watcher that works before and after GNOME Shell 51.
 *
 * GNOME Shell 51 removed its private pointerWatcher.js module in favour of
 * Meta.CursorTracker's position-invalidated signal. Older Shell releases do
 * not expose that signal, so use the former polling behaviour as a fallback.
 *
 * @returns {PointerWatcher}
 */
export function getPointerWatcher() {
    pointerWatcher ??= new PointerWatcher();
    return pointerWatcher;
}

export function destroyPointerWatcher() {
    pointerWatcher?.destroy();
    pointerWatcher = null;
}

class PointerWatch {
    constructor(watcher, interval, callback) {
        this.watcher = watcher;
        this.interval = interval;
        this.callback = callback;
    }

    remove() {
        this.watcher._removeWatch(this);
    }
}

class PointerWatcher {
    constructor() {
        this._watches = [];
        this._cursorTracker = null;
        this._positionInvalidatedId = 0;
        this._timeoutId = 0;
        this._timeoutInterval = 0;
        this._pointerX = null;
        this._pointerY = null;
    }

    addWatch(interval, callback) {
        // Avoid calling a new watch for the pointer's current position.
        this._updatePointer();

        const watch = new PointerWatch(this, interval, callback);
        this._watches.push(watch);

        if (Utils.is_wayland_compositor())
            this._connectSignal();
        else
            this._startPolling(interval);

        return watch;
    }

    _removeWatch(watch) {
        const index = this._watches.indexOf(watch);
        if (index === -1)
            return;

        this._watches.splice(index, 1);
        if (this._watches.length === 0)
            this._removeSource();
    }

    destroy() {
        this._watches = [];
        this._removeSource();
        this._cursorTracker = null;
    }

    _getCursorTracker() {
        // GNOME 45–47 do not expose get_cursor_tracker() on the backend
        return global.backend.get_cursor_tracker?.() ??
            Meta.CursorTracker.get_for_display(global.display);
    }

    _connectSignal() {
        if (this._positionInvalidatedId)
            return;

        this._cursorTracker ??= this._getCursorTracker();
        this._positionInvalidatedId = this._cursorTracker.connect(
            'position-invalidated', () => this._updatePointer());
    }

    _startPolling(interval) {
        if (this._timeoutId && interval >= this._timeoutInterval)
            return;

        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);

        this._timeoutInterval = interval;
        this._timeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            interval,
            () => {
                this._updatePointer();
                return GLib.SOURCE_CONTINUE;
            });
        GLib.Source.set_name_by_id(
            this._timeoutId, '[paperwm] pointer watcher');
    }

    _removeSource() {
        if (this._positionInvalidatedId) {
            this._cursorTracker.disconnect(this._positionInvalidatedId);
            this._positionInvalidatedId = 0;
        }

        if (this._timeoutId) {
            GLib.source_remove(this._timeoutId);
            this._timeoutId = 0;
            this._timeoutInterval = 0;
        }
    }

    _updatePointer() {
        const [x, y] = global.get_pointer();
        if (this._pointerX === x && this._pointerY === y)
            return;

        this._pointerX = x;
        this._pointerY = y;

        // A callback may remove itself, so only advance while the same watch
        // remains at the current index.
        for (let i = 0; i < this._watches.length;) {
            const watch = this._watches[i];
            watch.callback(x, y);
            if (watch === this._watches[i])
                i++;
        }
    }
}
