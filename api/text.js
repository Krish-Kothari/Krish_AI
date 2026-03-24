const { sendJson, readJsonBody, proxyText } = require('./_shared');

module.exports = async function handler(req, res) {
    try {
        if (req.method === 'OPTIONS') {
            res.statusCode = 204;
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
            res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
            res.end();
            return;
        }

        if (req.method !== 'POST') {
            sendJson(res, 405, { error: 'Method not allowed' });
            return;
        }

        const body = await readJsonBody(req);
        const text = await proxyText(body.messages || []);
        sendJson(res, 200, { text });
    } catch (error) {
        sendJson(res, 500, { error: error.message || 'Internal server error' });
    }
};
