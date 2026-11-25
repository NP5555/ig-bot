const fs = require('fs');
const path = require('path');
const { loadConfig } = require('../src/config');
const { uploadImage } = require('../src/storage');
const logger = require('../src/logger');

async function main() {
  const config = loadConfig({
    required: ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'],
  });

  const outputDir = path.resolve(__dirname, '..', 'output');
  const sampleFiles = fs.existsSync(outputDir)
    ? fs.readdirSync(outputDir).filter((f) => f.endsWith('.jpg'))
    : [];

  if (sampleFiles.length === 0) {
    throw new Error('No .jpg files in output/ to test upload. Run test-cloudflare.js or a dry-run first.');
  }

  const filePath = path.join(outputDir, sampleFiles[0]);
  const buffer = fs.readFileSync(filePath);

  logger.info(`Uploading ${filePath} to Cloudinary (folder: ig-bot)...`);
  const url = await uploadImage(buffer, config, {
    publicId: `test-upload-${Date.now()}`,
  });

  logger.info(`Upload succeeded! Public URL: ${url}`);
}

main().catch((err) => {
  logger.error(`Cloudinary test failed: ${err.message}`);
  process.exit(1);
});
