import http from 'node:http';
import { createProtonCloudApp } from './app.js';
import { getLanAddresses } from './utils/fsAtomic.js';

async function main() {
  const instance = await createProtonCloudApp();
  const cfg = instance.configStore.getConfig();
  const port = process.env.PORT ? Number(process.env.PORT) : cfg.port;

  const server = http.createServer(instance.app);
  server.listen(port, '0.0.0.0', () => {
    const lanIps = getLanAddresses();
    console.log('');
    console.log('=======================================================');
    console.log('  ProtonCloud — Steam Proton Prefix Network Cloud');
    console.log('=======================================================');
    console.log(`  Mode:      ${cfg.mode.toUpperCase()}`);
    console.log(`  Device:    ${cfg.deviceName} (${process.platform}/${process.arch})`);
    console.log(`  Local UI:  http://localhost:${port}`);
    for (const ip of lanIps) {
      console.log(`  LAN URL:   http://${ip}:${port}`);
    }
    console.log(`  Vault Dir: ${cfg.vaultDir}`);
    console.log('=======================================================');
    console.log('');
  });

  const gracefulExit = async () => {
    console.log('\nShutting down ProtonCloud...');
    await instance.shutdown();
    server.close(() => {
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void gracefulExit());
  process.on('SIGTERM', () => void gracefulExit());
}

main().catch((err) => {
  console.error('Failed to start ProtonCloud:', err);
  process.exit(1);
});
