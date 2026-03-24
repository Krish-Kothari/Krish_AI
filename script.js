// State
let messageHistory = [
    {
        role: "system",
        content: "You are a helpful and creative AI assistant."
    }
];

// DOM Elements
const chatHistoryElement = document.getElementById('chat-history');
const userInput = document.getElementById('user-input');
const sendBtn = document.getElementById('send-btn');
const sendBtnIcon = document.getElementById('send-btn-icon');
const generateImageBtn = document.getElementById('generate-image-btn');
const modeTextBtn = document.getElementById('mode-text-btn');
const modeImageBtn = document.getElementById('mode-image-btn');
const toolbarTip = document.getElementById('toolbar-tip');
const loadingIndicator = document.getElementById('loading-indicator');
const loadingText = document.getElementById('loading-text');
const clearChatBtn = document.getElementById('clear-chat');
const toast = document.getElementById('toast');

let inputMode = 'text';

const API_BASE = (window.location.hostname === 'localhost' && window.location.port !== '3002')
    ? 'http://localhost:3002'
    : '';

// Auto-resize textarea
userInput.addEventListener('input', function () {
    this.style.height = 'auto';
    this.style.height = this.scrollHeight + 'px';
});

function showToast(message) {
    toast.textContent = message;
    toast.classList.add('show');
    setTimeout(() => {
        toast.classList.remove('show');
    }, 3000);
}

function setInputMode(mode) {
    inputMode = mode;
    const isImageMode = mode === 'image';

    modeTextBtn.classList.toggle('active', !isImageMode);
    modeImageBtn.classList.toggle('active', isImageMode);
    modeTextBtn.setAttribute('aria-pressed', String(!isImageMode));
    modeImageBtn.setAttribute('aria-pressed', String(isImageMode));

    if (isImageMode) {
        userInput.placeholder = 'Describe the image you want to generate...';
        toolbarTip.textContent = 'Image mode: press Enter to generate image.';
        sendBtn.title = 'Generate image';
        sendBtn.setAttribute('aria-label', 'Generate image');
        sendBtnIcon.classList.remove('fa-paper-plane');
        sendBtnIcon.classList.add('fa-wand-magic-sparkles');
    } else {
        userInput.placeholder = 'Ask anything or describe an image...';
        toolbarTip.textContent = 'Text mode: press Enter to send message.';
        sendBtn.title = 'Send message';
        sendBtn.setAttribute('aria-label', 'Send message');
        sendBtnIcon.classList.remove('fa-wand-magic-sparkles');
        sendBtnIcon.classList.add('fa-paper-plane');
    }
}

// Send Message Flow (Text Generation)
async function handleSendText() {
    const text = userInput.value.trim();
    if (!text) return;

    userInput.value = '';
    userInput.style.height = 'auto';

    appendMessage('user', text);
    messageHistory.push({ role: 'user', content: text });

    showLoading('Thinking...');

    try {
        const responseText = await queryText(messageHistory);
        appendMessage('bot', responseText);
        messageHistory.push({ role: 'assistant', content: responseText });
    } catch (error) {
        console.error(error);
        appendMessage('bot', `⚠️ <strong>Oops!</strong> ${error.message || 'Something went wrong. Please try again.'}`);
    } finally {
        hideLoading();
    }
}

// Generate Image Flow
async function handleGenerateImage() {
    const prompt = userInput.value.trim();
    if (!prompt) {
        showToast('Please enter a prompt to generate an image!');
        return;
    }

    userInput.value = '';
    userInput.style.height = 'auto';

    appendMessage('user', `✨ Generate: ${prompt}`);
    showLoading('Generating image...');

    try {
        const imageUrl = await generateImage(prompt);
        appendImageMessage('bot', imageUrl, prompt);
        messageHistory.push({ role: 'assistant', content: `[Generated Image: ${prompt}]` });
    } catch (error) {
        console.error(error);
        appendMessage('bot', `🎨 <strong>Image error:</strong> ${error.message || 'Unable to generate image.'}`);
    } finally {
        hideLoading();
    }
}

// Text API
async function queryText(messages) {
    const response = await fetch(`${API_BASE}/api/text`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ messages }),
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(payload.error || `Text API failed: ${response.status}`);
    }

    return payload.text || "Sorry, I couldn't generate a response.";
}

// Image API
async function generateImage(prompt) {
    const response = await fetch(`${API_BASE}/api/image`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ prompt }),
    });

    if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error || `Image API failed: ${response.status}`);
    }

    const imageBlob = await response.blob();
    return URL.createObjectURL(imageBlob);
}

async function generateImageViaFalQueue(prompt) {
    const queueEndpoint = 'https://router.huggingface.co/fal-ai/fal-ai/flux-lora?_subdomain=queue';

    const response = await fetch(queueEndpoint, {
        headers: {
            Authorization: `Bearer ${HF_TOKEN}`,
            'Content-Type': 'application/json',
        },
        method: 'POST',
        body: JSON.stringify({ prompt }),
    });

    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`FAL queue error: ${response.status} ${response.statusText} - ${errText.slice(0, 180)}`);
    }

    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('image/')) {
        const imageBlob = await response.blob();
        return URL.createObjectURL(imageBlob);
    }

    const payload = await response.json();
    const directImageUrl = extractImageUrl(payload);
    if (directImageUrl) {
        await preloadImage(directImageUrl, 45000);
        return directImageUrl;
    }

    const statusUrl = payload.status_url || payload.links?.status || payload.urls?.status || null;
    const responseUrl = payload.response_url || payload.links?.response || payload.urls?.response || null;

    if (!statusUrl && !responseUrl) {
        throw new Error('FAL response did not include an image or queue URLs.');
    }

    return await pollFalQueueForImage(statusUrl, responseUrl);
}

async function pollFalQueueForImage(statusUrl, responseUrl) {
    let currentStatusUrl = statusUrl;
    let currentResponseUrl = responseUrl;

    for (let i = 0; i < 30; i++) {
        const pollUrl = currentResponseUrl || currentStatusUrl;
        if (!pollUrl) break;

        const pollRes = await fetch(pollUrl, {
            headers: {
                Authorization: `Bearer ${HF_TOKEN}`,
                'Content-Type': 'application/json',
            },
            method: 'GET',
        });

        if (pollRes.ok) {
            const pollType = pollRes.headers.get('content-type') || '';
            if (pollType.includes('image/')) {
                const imgBlob = await pollRes.blob();
                return URL.createObjectURL(imgBlob);
            }

            const data = await pollRes.json();
            const imageUrl = extractImageUrl(data);
            if (imageUrl) {
                await preloadImage(imageUrl, 45000);
                return imageUrl;
            }

            const state = String(data.status || data.state || '').toUpperCase();
            if (state === 'FAILED' || state === 'ERROR') {
                throw new Error(data.error || 'Image job failed on queue.');
            }

            if (data.response_url) currentResponseUrl = data.response_url;
            if (data.status_url) currentStatusUrl = data.status_url;
        }

        await sleep(2000);
    }

    throw new Error('Image generation timed out in queue.');
}

async function generateImageViaHfModel(prompt) {
    const response = await fetch('https://api-inference.huggingface.co/models/black-forest-labs/FLUX.1-schnell', {
        headers: {
            Authorization: `Bearer ${HF_TOKEN}`,
            'Content-Type': 'application/json',
        },
        method: 'POST',
        body: JSON.stringify({ inputs: prompt }),
    });

    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`HF image fallback error: ${response.status} ${response.statusText} - ${errText.slice(0, 180)}`);
    }

    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('image/')) {
        const imageBlob = await response.blob();
        return URL.createObjectURL(imageBlob);
    }

    const payload = await response.json();
    const imageUrl = extractImageUrl(payload);
    if (!imageUrl) {
        throw new Error('Fallback response did not contain an image.');
    }

    await preloadImage(imageUrl, 45000);
    return imageUrl;
}

async function generateImageViaDirectUrl(prompt) {
    const encodedPrompt = encodeURIComponent(prompt);
    const seed = Date.now();

    const candidates = [
        `https://image.pollinations.ai/prompt/${encodedPrompt}?model=flux&width=768&height=768&seed=${seed}&nologo=true`,
        `https://image.pollinations.ai/prompt/${encodedPrompt}?width=768&height=768&seed=${seed + 1}&nologo=true`
    ];

    for (const url of candidates) {
        try {
            await preloadImage(url, 45000);
            return url;
        } catch (error) {
            console.warn('Direct URL candidate failed:', error.message);
        }
    }

    throw new Error('Image providers are blocked in this browser session. Please retry on a different network or disable blocking extensions.');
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
        data.data?.image?.url ||
        data.data?.images?.[0]?.url ||
        data.data?.images?.[0] ||
        data.result?.images?.[0]?.url ||
        data.result?.images?.[0] ||
        null
    );
}

function preloadImage(url, timeoutMs) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        const timer = setTimeout(() => reject(new Error('Image load timeout')), timeoutMs);

        img.onload = () => {
            clearTimeout(timer);
            resolve();
        };

        img.onerror = () => {
            clearTimeout(timer);
            reject(new Error('Image load failed'));
        };

        img.src = url;
    });
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// UI Helpers
function appendMessage(role, text) {
    const messageDiv = document.createElement('div');
    messageDiv.className = `message ${role}-message`;

    const iconClass = role === 'user' ? 'fa-user' : 'fa-robot';

    let displayText = text;
    if (role === 'user') {
        displayText = text.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    messageDiv.innerHTML = `
        <div class="message-avatar">
            <i class="fa-solid ${iconClass}"></i>
        </div>
        <div class="message-bubble">
            ${formatText(displayText, role === 'user')}
        </div>
    `;

    chatHistoryElement.appendChild(messageDiv);
    scrollToBottom();
}

function appendImageMessage(role, imageUrl, promptText) {
    const messageDiv = document.createElement('div');
    messageDiv.className = `message ${role}-message`;

    const safePrompt = promptText.replace(/</g, '&lt;').replace(/>/g, '&gt;');

    messageDiv.innerHTML = `
        <div class="message-avatar">
            <i class="fa-solid fa-robot"></i>
        </div>
        <div class="message-bubble">
            <p>Here is your generated image for: "<em>${safePrompt}</em>"</p>
            <img src="${imageUrl}" class="generated-image" alt="Generated by AI" loading="lazy">
        </div>
    `;

    chatHistoryElement.appendChild(messageDiv);
    setTimeout(scrollToBottom, 100);
}

function formatText(text, isUserMessage = false) {
    if (isUserMessage) {
        return text.replace(/\n/g, '<br>');
    }

    return text
        .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
        .replace(/\*(.*?)\*/g, '<em>$1</em>')
        .replace(/\n/g, '<br>');
}

function scrollToBottom() {
    chatHistoryElement.scrollTop = chatHistoryElement.scrollHeight;
}

function showLoading(text) {
    loadingText.textContent = text;
    loadingIndicator.style.display = 'flex';
    scrollToBottom();
}

function hideLoading() {
    loadingIndicator.style.display = 'none';
}

// Events
sendBtn.addEventListener('click', () => {
    if (inputMode === 'image') {
        handleGenerateImage();
    } else {
        handleSendText();
    }
});
generateImageBtn.addEventListener('click', handleGenerateImage);
modeTextBtn.addEventListener('click', () => setInputMode('text'));
modeImageBtn.addEventListener('click', () => setInputMode('image'));

userInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (inputMode === 'image') {
            handleGenerateImage();
        } else {
            handleSendText();
        }
    }
});

clearChatBtn.addEventListener('click', () => {
    messageHistory = [
        {
            role: 'system',
            content: 'You are a helpful and creative AI assistant.'
        }
    ];

    while (chatHistoryElement.children.length > 1) {
        chatHistoryElement.removeChild(chatHistoryElement.lastChild);
    }
});

setInputMode('text');
