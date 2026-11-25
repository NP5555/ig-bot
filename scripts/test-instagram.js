const fs = require('fs');
const path = require('path');
const { loadConfig } = require('../src/config');
const { uploadImage } = require('../src/storage');
const { buildCaption, publishCarousel } = require('../src/instagram');
const logger = require('../src/logger');

async function main() {
  if (!process.argv.includes('--confirm')) {
    console.log(
      'Safety check: this script publishes a REAL test carousel to your Instagram account.\n' +
      'Verify you have 3 JPEG images in output/ (or run a dry-run first), then run:\n' +
      '  node scripts/test-instagram.js --confirm'
    );
    process.exit(0);
  }

  const config = loadConfig({
    required: [
      'CLOUDINARY_CLOUD_NAME',
      'CLOUDINARY_API_KEY',
      'CLOUDINARY_API_SECRET',
      'IG_USER_ID',
      'IG_ACCESS_TOKEN',
    ],
  });

  const outputDir = path.resolve(__dirname, '..', 'output');
  const jpgFiles = fs.existsSync(outputDir)
    ? fs.readdirSync(outputDir).filter((f) => f.endsWith('.jpg')).sort().slice(0, 3)
    : [];

  if (jpgFiles.length < 3) {
    throw new Error('Need at least 3 .jpg files in output/ to publish a test carousel. Run `node src/index.js --dry-run` first.');
  }

  const urls = [];
  for (const file of jpgFiles) {
    const buf = fs.readFileSync(path.join(outputDir, file));
    logger.info(`Uploading ${file} to Cloudinary...`);
    const url = await uploadImage(buf, config);
    urls.push(url);
  }

  const caption = [
    'Quiet words to steady the mind and inspire the heart. ✨',
    '',
    'تعریف میں عاجز رہیں اور تنقید میں اپنا توازن برقرار رکھیں۔',
    '"Stay grounded when praised and steady when criticized."',
    '',
    'Swipe through for today’s bilingual Urdu & English reflections. 🌿',
    '',
    '#KhwabGallery #UrduQuotes #DailyQuotes #MotivationalQuotes #BilingualQuotes #DailyInspiration #Mindfulness #PoetryAndArt',
    '',
    'AI-generated art',
  ].join('\n');
  const mediaId = await publishCarousel(urls, caption, config);
  logger.info(`Test carousel published successfully! Media ID: ${mediaId}`);
}

main().catch((err) => {
  logger.error(`Instagram test failed: ${err.message}`);
  process.exit(1);
});
