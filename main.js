'use strict';

const { Adapter } = require('@iobroker/adapter-core');
const { Cloud, CloudError } = require('./lib/cloud');

const buttons = {
    start: 'Starten oder fortsetzen', pause: 'Pausieren', resume: 'Fortsetzen',
    stop: 'Stoppen', dock: 'Zur Ladestation', locate: 'Signalton', spot: 'Spot-Reinigung',
};
const direct = { pause: 'pauseCleaning', resume: 'resumeCleaning', stop: 'stopCleaning', locate: 'findMe' };
const fields = {
    online: ['Erreichbar', 'boolean', 'indicator.reachable'],
    battery: ['Akku', 'number', 'value.battery', false, { unit: '%', min: 0, max: 100 }],
    charging: ['Lädt', 'boolean', 'indicator'],
    docked: ['An der Ladestation', 'boolean', 'indicator'],
    activity: ['Aktivität', 'string', 'text'],
    error: ['Roboterfehler', 'string', 'text'],
    alert: ['Roboterhinweis', 'string', 'text'],
    model: ['Modell', 'string', 'info.model'],
    firmware: ['Firmware', 'string', 'info.firmware'],
    lastCommandError: ['Letzter Befehlsfehler', 'string', 'text'],
    schedule: ['Vorhandenen Zeitplan aktivieren', 'boolean', 'switch.enable', true],
    custom: ['Benutzerdefinierte Reinigung (JSON)', 'string', 'json', true],
};
const active = [1, 2, 3, 11, 12];
const paused = state => state.state === 3 || (state.state === 2 && [6, 15].includes(state.action));
const cleaning = state => state.state === 2 && active.includes(state.action);

function activity(state) {
    if (state.state === 4) return 'error';
    if (paused(state)) return 'paused';
    if (cleaning(state)) return 'cleaning';
    if (state.state === 2 && state.action === 4) return 'returning';
    if (state.state === 2) return 'busy';
    if (state.state !== 1) return 'unknown';
    if (state.details?.isCharging) return 'charging';
    return state.details?.isDocked ? 'docked' : 'idle';
}

function customOptions(value) {
    let options;
    try {
        options = JSON.parse(value);
    } catch {
        throw new CloudError('Reinigungsparameter müssen ein JSON-Objekt sein.');
    }
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
        throw new CloudError('Reinigungsparameter müssen ein JSON-Objekt sein.');
    }
    const { mode = 2, navigation = 1, category = 2, zone } = options;
    if (Object.keys(options).some(key => !['mode', 'navigation', 'category', 'zone'].includes(key)) ||
        ![1, 2].includes(mode) || ![1, 2, 3].includes(navigation) || ![2, 4].includes(category) ||
        (zone !== undefined && (category !== 4 || typeof zone !== 'string' || !zone.trim()))) {
        throw new CloudError('Ungültige Reinigungsparameter. Zonen benötigen Kategorie 4.');
    }
    return { mode, navigation, category, zone: zone?.trim() };
}

class MyKobold extends Adapter {
    constructor(options = {}) {
        super({ ...options, name: 'mykobold' });
        this.cloud = new Cloud();
        this.robots = new Map();
        this.queue = Promise.resolve();
        this.stopping = false;
        this.on('ready', () => this.enqueue(() => this.ready()));
        this.on('message', message => this.enqueue(() => this.onMessage(message)));
        this.on('stateChange', (id, state) => {
            if (state && !state.ack) this.enqueue(() => this.onWrite(id, state.val));
        });
        this.on('unload', callback => {
            this.stopping = true;
            clearTimeout(this.timer);
            this.cloud.abort.abort();
            this.write('info.connection', false).catch(() => {}).finally(callback);
        });
    }

    enqueue(task) {
        this.queue = this.queue.then(() => {
            if (!this.stopping) return task();
        }).catch(error => this.log.warn(this.errorText(error)));
        return this.queue;
    }

    errorText(error) {
        return error instanceof CloudError ? error.message : 'Interner Adapterfehler (' + (error?.name || 'Error') + ').';
    }

    write(id, val) {
        if (this.stopping && id !== 'info.connection') return Promise.resolve();
        return this.setStateChangedAsync(id, { val, ack: true });
    }

    async ready() {
        await this.write('info.connection', false);
        await this.subscribeStatesAsync('robots.*');
        await this.setObjectNotExistsAsync('robots', {
            type: 'folder', common: { name: 'MyKobold-Roboter' }, native: {},
        });
        const saved = this.config.credentials;
        if (saved) {
            try {
                await this.loadRobots(JSON.parse(saved));
            } catch (error) {
                this.log.warn('Geräte konnten nicht geladen werden. Bitte erneut verbinden. ' + this.errorText(error));
            }
        }
        await this.poll();
    }

    async loadRobots(devices) {
        const next = new Map();
        for (const robot of devices) {
            const root = 'robots.' + robot.serial;
            await this.extendObjectAsync(root, { type: 'device', common: { name: robot.name }, native: {} });
            for (const [id, label] of Object.entries(buttons)) {
                await this.define(root + '.' + id, [label, 'boolean', id === 'stop' ? 'button.stop' : 'button', true]);
            }
            for (const [id, definition] of Object.entries(fields)) await this.define(root + '.' + id, definition);
            next.set(robot.serial, robot);
        }
        this.robots = next;
    }

    define(id, [name, type, role, write = false, limits = {}]) {
        return this.setObjectNotExistsAsync(id, {
            type: 'state', common: { name, type, role, read: role !== 'button' && role !== 'button.stop', write, ...limits },
            native: {},
        });
    }

    async onMessage(message) {
        if (!message?.callback || !['requestCode', 'pair'].includes(message.command)) return;
        let result;
        try {
            const email = String(message.message?.email ?? '').trim().toLowerCase();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
                throw new CloudError('Bitte eine gültige MyKobold-E-Mail eingeben.');
            }
            if (message.command === 'requestCode') {
                await this.cloud.requestCode(email);
                result = 'Einmalcode angefordert. Bitte den E-Mail-Posteingang prüfen.';
            } else {
                const otp = String(message.message?.otp ?? '').trim();
                if (!/^\d{4,10}$/.test(otp)) throw new CloudError('Bitte den Einmalcode aus der E-Mail eingeben.');
                const devices = await this.cloud.discover(email, otp);
                if (this.stopping) return;
                await this.updateConfig({ credentials: JSON.stringify(devices) });
                result = devices.length + ' Gerät(e) verbunden. ioBroker lädt die Instanzkonfiguration neu.';
            }
            this.sendTo(message.from, message.command, { result }, message.callback);
        } catch (error) {
            this.sendTo(message.from, message.command, { error: this.errorText(error) }, message.callback);
        }
    }

    async readRobot(robot) {
        const state = await this.cloud.robot(robot, 'getRobotState');
        if (!Number.isInteger(state.state)) throw new CloudError('Ungültiger Roboterstatus.');
        return state;
    }

    async refresh(robot) {
        const root = 'robots.' + robot.serial + '.';
        const state = await this.readRobot(robot);
        const details = state.details ?? {};
        robot.online = true;
        if (typeof details.isScheduleEnabled === 'boolean') robot.schedule = details.isScheduleEnabled;
        const values = {
            online: true, activity: activity(state), battery: details.charge,
            charging: details.isCharging, docked: details.isDocked,
            schedule: robot.schedule, error: state.error ?? '', alert: state.alert ?? '',
            model: state.meta?.modelName, firmware: state.meta?.firmware,
        };
        for (const [key, val] of Object.entries(values)) {
            if (typeof val === fields[key][1]) await this.write(root + key, val);
        }
    }

    async poll() {
        try {
            const results = await Promise.all([...this.robots.values()].map(async robot => {
                try {
                    await this.refresh(robot);
                    return true;
                } catch (error) {
                    robot.online = false;
                    const root = 'robots.' + robot.serial + '.';
                    await this.write(root + 'online', false);
                    await this.write(root + 'activity', 'offline');
                    if (!this.stopping) this.log.debug(robot.serial + ' – ' + this.errorText(error));
                    return false;
                }
            }));
            await this.write('info.connection', !this.stopping && results.includes(true));
        } finally {
            if (!this.stopping) {
                const seconds = Number(this.config.interval) || 60;
                this.timer = setTimeout(() => this.enqueue(() => this.poll()),
                    Math.min(3600, Math.max(30, seconds)) * 1000);
            }
        }
    }

    async onWrite(id, value) {
        const relative = id.slice(this.namespace.length + 1);
        const [, serial, command] = /^robots\.([\w-]+)\.([\w]+)$/.exec(relative) ?? [];
        const robot = this.robots.get(serial);
        const button = Object.hasOwn(buttons, command);
        if (!robot || (!button && !['schedule', 'custom'].includes(command))) return;
        const root = 'robots.' + serial + '.';
        let schedule = robot.schedule;
        if (button && value !== true) {
            await this.write(relative, false);
            return;
        }
        try {
            await this.command(robot, command, value);
            if (command === 'schedule') schedule = value;
            await this.write(root + 'lastCommandError', '');
        } catch (error) {
            const text = this.errorText(error);
            await this.write(root + 'lastCommandError', text);
            this.log.warn(serial + ' – ' + text);
        } finally {
            if (button || command === 'custom') await this.write(relative, button ? false : '');
            if (command === 'schedule') {
                robot.schedule = schedule;
                await this.write(relative, schedule ?? null);
            }
            try {
                await this.refresh(robot);
            } catch {
                robot.online = false;
                await this.write(root + 'online', false);
                await this.write(root + 'activity', 'offline');
            }
            await this.write('info.connection', !this.stopping && [...this.robots.values()].some(device => device.online));
        }
    }

    async command(robot, command, value) {
        const send = (cmd, params) => this.cloud.robot(robot, cmd, params);
        if (Object.hasOwn(direct, command)) return send(direct[command]);
        if (command === 'schedule') {
            if (typeof value !== 'boolean') throw new CloudError('Der Zeitplan erwartet true oder false.');
            return send(value ? 'enableSchedule' : 'disableSchedule');
        }
        const options = command === 'custom' ? customOptions(value) : { mode: 2, navigation: 1, category: 2 };
        const state = await this.readRobot(robot);
        if (command === 'dock') {
            if (cleaning(state)) await send('pauseCleaning');
            return send('sendToBase');
        }
        if (command === 'start' && paused(state)) return send('resumeCleaning');
        if (command === 'spot') {
            const spot = state.availableServices?.spotCleaning;
            const size = { spotWidth: 400, spotHeight: 400 };
            if (spot === 'basic-1') return send('startCleaning', { category: 3, mode: 2, modifier: 2, ...size });
            if (spot === 'basic-3') return send('startCleaning', { category: 3, ...size });
            if (spot === 'minimal-2') return send('startCleaning', { category: 3, modifier: 2, navigationMode: 1 });
            if (spot === 'micro-2') return send('startCleaning', { category: 3, navigationMode: 1 });
            throw new CloudError('Spot-Reinigung wird vom Roboter nicht gemeldet.');
        }
        const { category, mode, navigation, zone } = options;
        const service = state.availableServices?.houseCleaning;
        if (!['basic-1', 'basic-2', 'basic-3', 'basic-4', 'minimal-2'].includes(service)) {
            throw new CloudError('Die Reinigungsschnittstelle des Roboters wird nicht unterstützt.');
        }
        const params = { category };
        if (service !== 'minimal-2') Object.assign(params, { mode, modifier: 1 });
        if (service !== 'basic-1') params.navigationMode = navigation;
        if (zone) {
            if (!['basic-3', 'basic-4'].includes(service)) throw new CloudError('Dieser Roboter meldet keine Zonenunterstützung.');
            const maps = await send('getMapBoundaries', { mapId: null });
            const boundaries = maps?.data?.boundaries;
            const matches = Array.isArray(boundaries) ? boundaries.filter(item =>
                typeof item?.name === 'string' && typeof item.id === 'string' &&
                item.name.toLowerCase() === zone.toLowerCase()) : [];
            if (matches.length !== 1) throw new CloudError('Zone fehlt oder der Name ist nicht eindeutig.');
            params.boundaryId = matches[0].id;
        }
        return send('startCleaning', params);
    }
}

if (require.main === module) new MyKobold();
else module.exports = options => new MyKobold(options);
