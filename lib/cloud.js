'use strict';

const { createHmac } = require('node:crypto');

const auth = 'https://mykobold.eu.auth0.com';
const clientId = 'KY4YbVAvtgB7lp8vIbWQ7zLk3hssZlhR';

class CloudError extends Error {}

const authErrorCodes = new Set([
    'access_denied', 'invalid_grant', 'invalid_scope', 'unauthorized_client',
    'unsupported_grant_type', 'too_many_attempts', 'blocked_user',
]);

class Cloud {
    constructor(fetcher = fetch) {
        this.fetch = fetcher;
        this.abort = new AbortController();
    }

    async request(url, options = {}, step = 'MyKobold-Anfrage') {
        let response;
        try {
            response = await this.fetch(url, {
                ...options,
                redirect: 'error',
                signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(12000)]),
            });
        } catch {
            throw new CloudError(step + ': Verbindung fehlgeschlagen oder Zeitlimit erreicht.');
        }
        if (!response.ok) {
            let code = '';
            if (url === auth + '/oauth/token') {
                const error = await response.json().catch(() => null);
                if (authErrorCodes.has(error?.error)) code = ' (' + error.error + ')';
            }
            throw new CloudError(step + ': HTTP ' + response.status + code + '.', { cause: response.status });
        }
        try {
            return await response.json();
        } catch {
            throw new CloudError(step + ': Ungültige Antwort.');
        }
    }

    post(url, data, step) {
        return this.request(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
        }, step);
    }

    requestCode(email) {
        return this.post(auth + '/passwordless/start', {
            client_id: clientId, connection: 'email', email, send: 'code',
        }, 'MyKobold-Code anfordern');
    }

    async discover(email, otp) {
        const token = await this.post(auth + '/oauth/token', {
            prompt: 'login',
            grant_type: 'http://auth0.com/oauth/grant-type/passwordless/otp',
            scope: 'openid email profile read:current_user offline_access',
            locale: 'en', otp, source: 'vorwerk_auth0', platform: 'ios',
            audience: auth + '/userinfo', username: email, client_id: clientId, realm: 'email',
            country_code: 'DE',
        }, 'MyKobold-Einmalcode prüfen (Auth0)');
        if (!token?.id_token) throw new CloudError('MyKobold lieferte kein Anmeldetoken.');
        const devices = await this.discoverDevices(token.id_token);
        if (!Array.isArray(devices)) throw new CloudError('Ungültige Geräteliste von MyKobold.');
        const robots = devices.filter(device => (
            /^[a-z0-9_-]+$/i.test(device?.serial ?? '') &&
            typeof device.secret_key === 'string' && device.secret_key &&
            typeof device.nucleo_url === 'string' && device.nucleo_url.startsWith('https://')
        )).map(device => ({
            serial: device.serial, name: device.name || device.serial,
            secret: device.secret_key, endpoint: device.nucleo_url,
        }));
        if (!robots.length) throw new CloudError('Keine kompatiblen Roboter im MyKobold-Konto gefunden.');
        return robots;
    }

    async discoverDevices(idToken) {
        const baseUrl = 'https://beehive.ksecosys.com';
        const options = { headers: {
            Accept: 'application/vnd.neato.beehive.v1+json',
            Authorization: 'Auth0Bearer ' + idToken,
        } };
        try {
            return await this.request(baseUrl + '/users/me/robots', options, 'MyKobold-Geräteliste abrufen (Beehive)');
        } catch (error) {
            if (!(error instanceof CloudError) || error.cause !== 401) throw error;
        }

        const dashboard = await this.request(baseUrl + '/dashboard', options, 'MyKobold-Geräteliste abrufen (Beehive-Dashboard)');
        return dashboard?.robots;
    }

    async robot(robot, cmd, params) {
        const endpoint = new URL(robot.endpoint);
        if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) {
            throw new CloudError('Ungültige Cloud-Adresse des Roboters.');
        }
        const url = new URL('/vendors/vorwerk/robots/' + encodeURIComponent(robot.serial) + '/messages', endpoint);
        const body = JSON.stringify({ reqId: '1', cmd, params });
        const date = new Date().toUTCString();
        const signature = createHmac('sha256', robot.secret)
            .update([robot.serial.toLowerCase(), date, body].join('\n')).digest('hex');
        const result = await this.request(url, {
            method: 'POST', body,
            headers: {
                'Content-Type': 'application/json', Accept: 'application/vnd.neato.nucleo.v1',
                Date: date, Authorization: 'NEATOAPP ' + signature,
            },
        });
        if (result?.result !== 'ok') {
            const code = typeof result?.result === 'string' && /^[a-z_]{1,32}$/.test(result.result)
                ? result.result : 'unbekannt';
            throw new CloudError('Roboter meldet ' + code + ' (' + cmd + ').');
        }
        return result;
    }
}

module.exports = { Cloud, CloudError };
