const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = 3002;
const ROOT = __dirname;
const HF_TOKEN = process.env.HF_TOKEN;

function ensureToken() {
    if (!HF_TOKEN) {
        throw new Error('Missing HF_TOKEN environment variable. Start with: HF_TOKEN=your_token node server.js');
    }
}

function sendJson(res, status, payload) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
    });
    res.end(JSON.stringify(payload));
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractImageUrl(data) {
    if (!data || typeof data !== 'object') return null;

    return (
        data.image?.url ||
        data.images?.[0]?.url ||
        data.images?.[0] ||
        data.output?.image?.url ||
        data.output?.images?.[0]?.url ||
        data.output?.images?.[0] ||
        data.output?.[0]?.url ||
        data.output?.[0] ||
        data.result?.images?.[0]?.url ||
        data.result?.images?.[0] ||
        data.data?.images?.[0]?.url ||
        data.data?.images?.[0] ||
        null
    );
}

async function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        let body = '';
        req.on('data', (chunk) => {
            body += chunk;
            if (body.length > 1000000) {
                reject(new Error('Request body too large'));
            }
        });
        req.on('end', () => {
            try {
                resolve(body ? JSON.parse(body) : {});
            } catch {
                reject(new Error('Invalid JSON body'));
            }
        });
        req.on('error', reject);
    });
}

async function proxyText(messages) {
    ensureToken();
    const response = await fetch('https://router.huggingface.co/v1/chat/completions', {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${HF_TOKEN}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            messages,
            model: 'Qwen/Qwen2.5-1.5B-Instruct:featherless-ai',
            max_tokens: 500,
        }),
    });

    const text = await response.text();
    if (!response.ok) {
        throw new Error(`Text API error ${response.status}: ${text.slice(0, 300)}`);
    }

    const data = JSON.parse(text);
    return data.choices?.[0]?.message?.content?.trim() || "Sorry, I couldn't generate a response.";
}

async function fetchImageBufferFromUrl(imageUrl) {
    const imageRes = await fetch(imageUrl);
    if (!imageRes.ok) {
        throw new Error(`Could not download generated image: ${imageRes.status}`);
    }

    const contentType = imageRes.headers.get('content-type') || 'image/png';
    const arrayBuffer = await imageRes.arrayBuffer();
    return { buffer: Buffer.from(arrayBuffer), contentType };
}

async function proxyImage(prompt) {
    try {
        return await proxyImageViaRouterModel('black-forest-labs/FLUX.1-schnell', prompt);
    } catch (error) {
        console.warn('FLUX schnell failed, trying SDXL fallback:', error.message);
    }

    try {
        return await proxyImageViaRouterModel('stabilityai/stable-diffusion-xl-base-1.0', prompt);
    } catch (error) {
        console.warn('SDXL fallback failed, trying FAL queue:', error.message);
    }

    return await proxyImageViaFal(prompt);
}

async function proxyImageViaRouterModel(modelId, prompt) {
    ensureToken();
    const endpoint = `https://router.huggingface.co/hf-inference/models/${encodeURIComponent(modelId)}`;
    const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${HF_TOKEN}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ inputs: prompt }),
    });

    if (!res.ok) {
        const err = await res.text();
        throw new Error(`Router model error ${res.status}: ${err.slice(0, 300)}`);
    }

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('image/')) {
        const arrayBuffer = await res.arrayBuffer();
        return { buffer: Buffer.from(arrayBuffer), contentType };
    }

    const payload = await res.json();
    const imageUrl = extractImageUrl(payload);
    if (imageUrl) {
        return await fetchImageBufferFromUrl(imageUrl);
    }

    throw new Error('Router model response did not contain an image.');
}

async function proxyImageViaFal(prompt) {
    ensureToken();
    const queueEndpoint = 'https://router.huggingface.co/fal-ai/fal-ai/flux-lora?_subdomain=queue';

    const firstRes = await fetch(queueEndpoint, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${HF_TOKEN}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ prompt }),
    });

    if (!firstRes.ok) {
        const err = await firstRes.text();
        throw new Error(`FAL queue error ${firstRes.status}: ${err.slice(0, 300)}`);
    }

    const firstType = firstRes.headers.get('content-type') || '';
    if (firstType.includes('image/')) {
        const arrayBuffer = await firstRes.arrayBuffer();
        return { buffer: Buffer.from(arrayBuffer), contentType: firstType };
    }

    const payload = await firstRes.json();
    const directImageUrl = extractImageUrl(payload);
    if (directImageUrl) {
        return fetchImageBufferFromUrl(directImageUrl);
    }

    let statusUrl = payload.status_url || payload.links?.status || payload.urls?.status || null;
    let responseUrl = payload.response_url || payload.links?.response || payload.urls?.response || null;

    if (!statusUrl && !responseUrl) {
        throw new Error('Queue accepted, but no status/response URL provided.');
    }

    for (let i = 0; i < 40; i++) {
        const pollUrl = responseUrl || statusUrl;
        if (!pollUrl) break;

        const pollRes = await fetch(pollUrl, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${HF_TOKEN}`,
                'Content-Type': 'application/json',
            },
        });

        if (pollRes.ok) {
            const pollType = pollRes.headers.get('content-type') || '';
            if (pollType.includes('image/')) {
                const arrayBuffer = await pollRes.arrayBuffer();
                return { buffer: Buffer.from(arrayBuffer), contentType: pollType };
            }

            const data = await pollRes.json();
            const imageUrl = extractImageUrl(data);
            if (imageUrl) {
                return fetchImageBufferFromUrl(imageUrl);
            }

            const state = String(data.status || data.state || '').toUpperCase();
            if (state === 'FAILED' || state === 'ERROR') {
                throw new Error(data.error || 'Image generation job failed.');
            }

            if (data.response_url) responseUrl = data.response_url;
            if (data.status_url) statusUrl = data.status_url;
        }

        await sleep(1500);
    }

    throw new Error('Image generation timed out.');
}

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
};

function serveStatic(req, res) {
    const rawPath = req.url === '/' ? '/index.html' : req.url;
    const safePath = path.normalize(rawPath).replace(/^\.+/, '');
    const filePath = path.join(ROOT, safePath);

    if (!filePath.startsWith(ROOT)) {
        sendJson(res, 403, { error: 'Forbidden' });
        return;
    }

    fs.readFile(filePath, (err, data) => {
        if (err) {
            sendJson(res, 404, { error: 'Not found' });
            return;
        }

        const ext = path.extname(filePath).toLowerCase();
        const mime = MIME_TYPES[ext] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': mime });
        res.end(data);
    });
}

const server = http.createServer(async (req, res) => {
    try {
        if (req.method === 'OPTIONS') {
            res.writeHead(204, {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
                'Access-Control-Allow-Headers': 'Content-Type,Authorization',
            });
            res.end();
            return;
        }

        if (req.method === 'POST' && req.url === '/api/text') {
            const body = await readJsonBody(req);
            const text = await proxyText(body.messages || []);
            sendJson(res, 200, { text });
            return;
        }

        if (req.method === 'POST' && req.url === '/api/image') {
            const body = await readJsonBody(req);
            const prompt = String(body.prompt || '').trim();
            if (!prompt) {
                sendJson(res, 400, { error: 'Prompt is required.' });
                return;
            }

            const image = await proxyImage(prompt);
            res.writeHead(200, {
                'Content-Type': image.contentType,
                'Cache-Control': 'no-store',
                'Access-Control-Allow-Origin': '*',
            });
            res.end(image.buffer);
            return;
        }

        if (req.method === 'GET') {
            serveStatic(req, res);
            return;
        }

        sendJson(res, 405, { error: 'Method not allowed' });
    } catch (error) {
        console.error(error);
        sendJson(res, 500, { error: error.message || 'Internal server error' });
    }
});

server.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
});
