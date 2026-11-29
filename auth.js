import fs from 'fs';
import http from 'http';
import net from 'net';
import url from 'url';
import readline from 'readline';
import { google } from 'googleapis';
import { config } from './src/config.js';
import { logger } from './src/utils/logger.js';

function isPortAvailable(port) {
  return new Promise((resolve) => {
    const tester = net.createServer()
      .once('error', () => resolve(false))
      .once('listening', () => {
        tester.close(() => resolve(true));
      })
      .listen(port, '0.0.0.0');
  });
}

async function resolveAvailablePort(preferredPorts = [3000, 3001, 3002, 8080]) {
  for (const p of preferredPorts) {
    if (await isPortAvailable(p)) {
      return p;
    }
  }
  return 3001;
}

async function authenticate() {
  console.log('\n=============================================================');
  console.log('       YOUTUBE DATA API v3 - ONE-TIME AUTHENTICATION         ');
  console.log('=============================================================\n');

  if (!fs.existsSync(config.youtube.clientSecretPath)) {
    logger.error(`client_secret.json not found at: ${config.youtube.clientSecretPath}`);
    logger.info('Please ensure client_secret.json is in the project root directory.');
    process.exit(1);
  }

  const rawSecret = JSON.parse(fs.readFileSync(config.youtube.clientSecretPath, 'utf8'));
  const credentials = rawSecret.installed || rawSecret.web;

  if (!credentials) {
    logger.error('Invalid client_secret.json: missing "installed" or "web" credentials object.');
    process.exit(1);
  }

  const { client_id, client_secret } = credentials;
  const PORT = await resolveAvailablePort([3000, 3001, 3002, 8080]);
  const redirectUri = `http://localhost:${PORT}/oauth2callback`;

  const oauth2Client = new google.auth.OAuth2(
    client_id,
    client_secret,
    redirectUri
  );

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline', // Crucial for getting refresh_token
    prompt: 'consent',      // Forces Google to issue a refresh_token
    scope: config.youtube.scopes,
  });

  console.log('-------------------------------------------------------------');
  console.log('STEP 1: Open the following URL in your web browser:\n');
  console.log(`\x1b[34m${authUrl}\x1b[0m\n`);
  console.log('STEP 2: Sign in with your Google Account:');
  console.log('        \x1b[33mchhabramadhav215@gmail.com\x1b[0m');
  console.log('        and select channel: \x1b[32mdailypulseshortss\x1b[0m (ID: UCj9-FNfudJWYkS2PXWdr-5w)');
  console.log('STEP 3: Click "Continue" / "Allow" to grant YouTube upload permissions.');
  console.log('-------------------------------------------------------------\n');

  let resolved = false;

  const finishAuth = async (code) => {
    if (resolved) return;
    resolved = true;

    try {
      logger.info('Exchanging authorization code for permanent tokens...');
      const { tokens } = await oauth2Client.getToken(code);
      oauth2Client.setCredentials(tokens);

      const minifiedTokenJson = JSON.stringify(tokens);

      // Save tokens permanently to token.json
      fs.writeFileSync(config.youtube.tokenPath, JSON.stringify(tokens, null, 2));
      logger.success(`Permanent tokens saved to: ${config.youtube.tokenPath}`);

      // Also save minified token secret file for convenience
      try {
        fs.writeFileSync('YOUTUBE_TOKEN_JSON.txt', minifiedTokenJson, 'utf8');
      } catch (_) {}

      // Verify connection by getting channel details
      const youtube = google.youtube({ version: 'v3', auth: oauth2Client });
      const channelRes = await youtube.channels.list({
        part: ['snippet', 'statistics'],
        mine: true,
      });

      const channel = channelRes.data.items?.[0];
      if (channel) {
        console.log('\n-------------------------------------------------------------');
        console.log(` CHANNEL CONNECTED: \x1b[32m${channel.snippet.title}\x1b[0m`);
        console.log(` Channel ID:       ${channel.id}`);
        console.log(` Subscriber Count: ${channel.statistics.subscriberCount || 'Hidden'}`);
        console.log(` Video Count:      ${channel.statistics.videoCount || 0}`);
        if (channel.id === 'UCj9-FNfudJWYkS2PXWdr-5w') {
          console.log(` Verification:     \x1b[32m✔ MATCHES target channel UCj9-FNfudJWYkS2PXWdr-5w\x1b[0m`);
        } else {
          console.log(` Verification:     Notice: connected ID is ${channel.id}`);
        }
        console.log('-------------------------------------------------------------\n');
      } else {
        logger.warn('Token saved, but no channel found on this Google account. Please ensure your channel exists.');
      }

      console.log('=============================================================');
      console.log('        YOUTUBE_TOKEN_JSON (COPY FOR GITHUB SECRETS)         ');
      console.log('=============================================================');
      console.log(minifiedTokenJson);
      console.log('=============================================================\n');

      logger.success('YouTube Authentication setup is COMPLETE!');
      logger.info('Value also written to: YOUTUBE_TOKEN_JSON.txt');
      setTimeout(() => process.exit(0), 1000);
    } catch (err) {
      logger.error('Failed to exchange tokens:', err.message);
      process.exit(1);
    }
  };

  // 1. Setup local HTTP server to capture browser redirect callback automatically
  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = url.parse(req.url, true);
      if (parsedUrl.pathname === '/oauth2callback' || parsedUrl.pathname === '/') {
        const code = parsedUrl.query.code;
        if (code) {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(`
            <html>
              <body style="font-family: sans-serif; text-align: center; padding: 50px; background: #0d1117; color: #58a6ff;">
                <h1>&#10004; Authentication Successful!</h1>
                <p style="color: #c9d1d9; font-size: 18px;">Your permanent YouTube tokens have been saved. You can close this window now.</p>
              </body>
            </html>
          `);
          server.close();
          await finishAuth(code);
        } else if (parsedUrl.query.error) {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          res.end('Authentication Error: ' + parsedUrl.query.error);
        }
      }
    } catch (e) {
      logger.error('Error handling redirect:', e.message);
    }
  });

  server.listen(PORT, () => {
    logger.info(`Listening for OAuth callback on ${redirectUri}...`);
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      logger.warn(`Port ${PORT} in use, will rely on manual code paste below.`);
    }
  });

  // 2. Setup manual readline fallback in case user wants or needs to paste the code
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  console.log('\x1b[33mTip:\x1b[0m If the browser does not automatically redirect or shows an error,');
  console.log('copy the authorization code from the URL (or paste the full redirected URL) below:');
  
  rl.question('\nEnter code or URL: ', async (input) => {
    rl.close();
    try {
      server.close();
    } catch (e) {}

    let code = input.trim();
    if (code.includes('code=')) {
      const match = code.match(/code=([^&]+)/);
      if (match) code = decodeURIComponent(match[1]);
    }
    await finishAuth(code);
  });
}

authenticate();
