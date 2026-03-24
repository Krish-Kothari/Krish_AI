const { sendJson, readJsonBody, proxyImage } = require('./_shared');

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
        const prompt = String(body.prompt || '').trim();
        if (!prompt) {
            sendJson(res, 400, { error: 'Prompt is required.' });
            return;
        }

        const image = await proxyImage(prompt);
        res.statusCode = 200;
        res.setHeader('Content-Type', image.contentType);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.end(image.buffer);
    } catch (error) {
        sendJson(res, 500, { error: error.message || 'Internal server error' });
    }
};
