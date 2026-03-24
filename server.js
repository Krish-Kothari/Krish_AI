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

function hasToken() {
    return Boolean(HF_TOKEN && HF_TOKEN.trim());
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
    if (hasToken()) {
        try {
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
        } catch (error) {
            console.warn('HF text failed, using fallback:', error.message);
        }
    }

    try {
        return await proxyTextViaPollinations(messages);
    } catch (error) {
        console.warn('Text provider fallback failed, using local fallback:', error.message);
    }

    return proxyTextViaLocal(messages);
}

function toPrompt(messages) {
    const safeMessages = Array.isArray(messages) ? messages : [];
    const lines = safeMessages
        .filter((m) => m && typeof m.content === 'string' && m.content.trim())
        .map((m) => `${m.role || 'user'}: ${m.content.trim()}`);

    if (lines.length === 0) {
        return 'You are a helpful assistant. Say hello.';
    }

    return lines.join('\n');
}

async function proxyTextViaPollinations(messages) {
    const prompt = toPrompt(messages);
    const endpoint = `https://text.pollinations.ai/${encodeURIComponent(prompt)}?model=openai`;
    const response = await fetch(endpoint);

    if (!response.ok) {
        const err = await response.text();
        throw new Error(`Text fallback failed ${response.status}: ${err.slice(0, 300)}`);
    }

    const text = (await response.text()).trim();
    return text || "Sorry, I couldn't generate a response.";
}

function proxyTextViaLocal(messages) {
    const prompt = toPrompt(messages);
    const lastLine = prompt.split('\n').slice(-1)[0] || 'user: Hello';
    const userText = lastLine.replace(/^user:\s*/i, '').trim() || 'Hello';

    return `I could not reach the upstream AI provider right now. Here is a quick local fallback reply: ${userText}`;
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
    if (hasToken()) {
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

        try {
            return await proxyImageViaFal(prompt);
        } catch (error) {
            console.warn('FAL queue failed, using direct fallback:', error.message);
        }
    }

    try {
        return await proxyImageViaPollinations(prompt);
    } catch (error) {
        console.warn('Image provider fallback failed, using local fallback:', error.message);
    }

    return proxyImageViaLocal(prompt);
}

async function proxyImageViaPollinations(prompt) {
    const encodedPrompt = encodeURIComponent(prompt);
    const seed = Date.now();
    const url = `https://image.pollinations.ai/prompt/${encodedPrompt}?model=flux&width=768&height=768&seed=${seed}&nologo=true`;
    const res = await fetch(url);

    if (!res.ok) {
        const err = await res.text();
        throw new Error(`Image fallback failed ${res.status}: ${err.slice(0, 300)}`);
    }

    const contentType = res.headers.get('content-type') || 'image/png';
    const arrayBuffer = await res.arrayBuffer();
    return { buffer: Buffer.from(arrayBuffer), contentType };
}

function escapeHtml(text) {
        return String(text)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');
}

function proxyImageViaLocal(prompt) {
        const safePrompt = escapeHtml(prompt).slice(0, 120);
        const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="768" height="768" viewBox="0 0 768 768">
    <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#0f172a"/>
            <stop offset="100%" stop-color="#1d4ed8"/>
        </linearGradient>
    </defs>
    <rect width="768" height="768" fill="url(#bg)"/>
    <text x="50%" y="44%" text-anchor="middle" fill="#e2e8f0" font-family="Arial, sans-serif" font-size="28">AI image service unavailable</text>
    <text x="50%" y="52%" text-anchor="middle" fill="#cbd5e1" font-family="Arial, sans-serif" font-size="20">Prompt:</text>
    <text x="50%" y="58%" text-anchor="middle" fill="#f8fafc" font-family="Arial, sans-serif" font-size="24">${safePrompt}</text>
</svg>`;

        return {
                buffer: Buffer.from(svg, 'utf-8'),
                contentType: 'image/svg+xml; charset=utf-8',
        };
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
    const pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname;
    const rawPath = pathname === '/' ? '/index.html' : pathname;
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
