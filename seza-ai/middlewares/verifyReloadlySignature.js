const crypto = require("crypto");

const reloadlyKeys = require("../config").get('reloadlyKeys'); // Load your secret key from config

const verifyReloadlySignature = (req, res, next) => {
    try {
        
        const requestBody = req.rawBody;
        const timestamp = req.headers['x-reloadly-request-timestamp'];
        const requestSignature = req.headers['x-reloadly-signature'];
        const signingKey = reloadlyKeys.reloadlyWebhookSecret; 

        if (!requestBody || !timestamp || !requestSignature || !signingKey) {
            return res.status(400).json({ error: 'Invalid request headers or body' });
        }

        // Check for possible replay attack (older than 5 minutes)
        if (Date.now() / 1000 - parseInt(timestamp, 10) > 300) {
            return res.status(403).json({ error: 'Possible replay attack detected' });
        }

        const dataToSign = `${requestBody}:${timestamp}`;
        const computedSignature = crypto
            .createHmac('sha256', signingKey)
            .update(dataToSign)
            .digest('hex');

        if (computedSignature !== requestSignature) {
            return res.status(401).json({ error: 'Invalid signature' });
        }

        next(); // Proceed to the next middleware if the signature is valid
    } catch (error) {
        return res.status(500).json({ error: 'Server error', details: error.message });
    }
};

module.exports = verifyReloadlySignature;

