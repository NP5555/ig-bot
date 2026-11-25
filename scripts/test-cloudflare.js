const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { loadConfig } = require('../src/config');
const { generateImage } = require('../src/cloudflare');
const logger = require('../src/logger');

async function main() {
  const config = loadConfig({ required: ['CF_ACCOUNT_ID', 'CF_API_TOKEN'] });
  const prompt = 'Hunza valley at sunrise, golden light, mist over mountains, cinematic landscape photo, high quality, no text, no watermark';

  logger.info('Testing Cloudflare Workers AI image generation...');
  const buffer = await generateImage(prompt, config);

  const outputDir = path.resolve(__dirname, '..', 'output');
  fs.mkdirSync(outputDir, { recursive: true });
  const outPath = path.join(outputDir, 'test-cloudflare.jpg');
  fs.writeFileSync(outPath, buffer);

  const meta = await sharp(buffer).metadata();
  logger.info(`Saved ${outPath} (${buffer.length} bytes, ${meta.width}x${meta.height}, format=${meta.format})`);

  if (meta.width !== 1080 || meta.height !== 1080 || meta.format !== 'jpeg') {
    throw new Error(`Unexpected image metadata: ${meta.width}x${meta.height} ${meta.format}`);
  }
}

main().catch((err) => {
  logger.error(`Cloudflare test failed: ${err.message}`);
  process.exit(1);
});
