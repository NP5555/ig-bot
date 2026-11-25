const { v2: cloudinary } = require('cloudinary');
const { retry } = require('./retry');
const logger = require('./logger');

function configureCloudinary(config) {
  cloudinary.config({
    cloud_name: config.cloudinaryCloudName,
    api_key: config.cloudinaryApiKey,
    api_secret: config.cloudinaryApiSecret,
    secure: true,
  });
}

function uploadBufferOnce(buffer, { folder = 'ig-bot', publicId } = {}) {
  return new Promise((resolve, reject) => {
    const options = {
      folder,
      resource_type: 'image',
      format: 'jpg',
    };
    if (publicId) {
      options.public_id = publicId;
    }

    const stream = cloudinary.uploader.upload_stream(options, (err, result) => {
      if (err) {
        return reject(new Error(`Cloudinary upload failed: ${err.message || err}`));
      }
      if (!result || !result.secure_url) {
        return reject(new Error('Cloudinary upload succeeded without secure_url'));
      }
      resolve(result.secure_url);
    });

    stream.end(buffer);
  });
}

async function uploadImage(buffer, config, options = {}) {
  configureCloudinary(config);

  return retry(
    () => uploadBufferOnce(buffer, options),
    {
      tries: 3,
      delayMs: 3000,
      backoff: 2,
      onRetry: (err, attempt, waitMs) => {
        logger.warn(`Cloudinary upload attempt ${attempt}/3 failed (${err.message}); retrying in ${waitMs}ms`);
      },
    }
  );
}

module.exports = {
  uploadImage,
};
