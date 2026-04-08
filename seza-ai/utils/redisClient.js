const { createClient } = require('redis');
const config = require('../config')
const redisClient = createClient({
    url: config.get('redisUrl') 
});

redisClient.on('error', (err) => console.error('Redis Error:', err));

const connectRedis = async () => {
    try {
        await redisClient.connect();
        console.log('🔌 Connected to Redis');
    } catch (error) {
        console.error('❌ Redis Connection Failed:', error);
    }
};

connectRedis();

module.exports = redisClient;
