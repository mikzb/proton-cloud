import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createProtonCloudApp, type ProtonCloudInstance } from '../server/app.js';

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startServer(instance: ProtonCloudInstance): Promise<{ url: string; server: http.Server }> {
  const server = http.createServer(instance.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  cleanups.push(async () => {
    await instance.shutdown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { url: `http://127.0.0.1:${addr.port}`, server };
}

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
  while (tempDirs.length > 0) {
    await fsp.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Two-Instance Hub <-> Agent LAN Sync Integration', () => {
  it('enforces Hub token auth, streams full backups, deduplicates unchanged prefixes, prunes retention, and restores over HTTP', async () => {
    const work = await makeTempDir('pcloud-e2e-');
    const hubData = path.join(work, 'hub-data');
    const agentData = path.join(work, 'agent-data');
    const steamRoot = path.join(work, 'steam');

    // Create a mock prefix on the Agent machine
    const saveFile = path.join(
      steamRoot,
      'steamapps',
      'compatdata',
      '374320',
      'pfx',
      'drive_c',
      'users',
      'steamuser',
      'save.sl2'
    );
    await fsp.mkdir(path.dirname(saveFile), { recursive: true });
    await fsp.writeFile(saveFile, 'SAVE_STATE_VERSION_1');
    await fsp.writeFile(
      path.join(steamRoot, 'steamapps', 'appmanifest_374320.acf'),
      `"AppState" { "appid" "374320" "name" "DARK SOULS III" }`
    );

    // Spin up Hub Server (retention = 2)
    const hub = await createProtonCloudApp({
      dataDir: hubData,
      disableMdns: true,
      disableDefaultSteamRoots: true,
    });
    await hub.configStore.updateConfig({
      mode: 'hub',
      deviceName: 'MacBook-Hub',
      retentionCount: 2,
      requireLanToken: true,
    });
    const hubToken = hub.configStore.getConfig().hubAccessToken;
    const { url: hubUrl } = await startServer(hub);

    // Unauthorized request to Hub must be rejected with 401
    await request(hub.app).get('/api/hub/games').expect(401);
    await request(hub.app).get('/api/hub/games').set('X-Hub-Token', 'wrong').expect(401);
    await request(hub.app).get('/api/hub/games').set('X-Hub-Token', hubToken).expect(200);

    // Spin up Agent pointing at Hub
    const agent = await createProtonCloudApp({
      dataDir: agentData,
      disableMdns: true,
      disableDefaultSteamRoots: true,
      extraSteamRoots: [steamRoot],
    });
    await agent.configStore.updateConfig({
      mode: 'agent',
      deviceName: 'SteamDeck-Agent',
      useRemoteHub: true,
      remoteHubUrl: hubUrl,
      remoteHubToken: hubToken,
      enableOnlineCloudCheck: false,
      selectedAppIds: ['374320'],
    });
    cleanups.push(() => agent.shutdown());

    // 1. Test connection
    const connRes = await request(agent.app)
      .post('/api/hub/test-connection')
      .send({ url: hubUrl, token: hubToken })
      .expect(200);
    expect(connRes.body.ok).toBe(true);
    expect(connRes.body.hubName).toBe('MacBook-Hub');

    // 2. First backup -> backed-up
    const sync1 = await request(agent.app).post('/api/local/sync').send({}).expect(200);
    expect(sync1.body.results[0].status).toBe('backed-up');
    const snap1Id = sync1.body.results[0].snapshot.snapshotId as string;

    // 3. Second backup with no changes -> skipped (deduplicated!)
    const sync2 = await request(agent.app).post('/api/local/sync').send({}).expect(200);
    expect(sync2.body.results[0].status).toBe('skipped');

    // 4. Modify save -> creates snap 2, then modify again -> creates snap 3 (retention=2 prunes snap 1!)
    await fsp.writeFile(saveFile, 'SAVE_STATE_VERSION_2');
    const sync3 = await request(agent.app).post('/api/local/sync').send({}).expect(200);
    expect(sync3.body.results[0].status).toBe('backed-up');
    const snap2Id = sync3.body.results[0].snapshot.snapshotId as string;

    await fsp.writeFile(saveFile, 'SAVE_STATE_VERSION_3');
    const sync4 = await request(agent.app).post('/api/local/sync').send({}).expect(200);
    expect(sync4.body.results[0].status).toBe('backed-up');

    // Verify retentionCount = 2 kept only the 2 newest snapshots
    const vaultRes = await request(agent.app).get('/api/vault/overview').expect(200);
    expect(vaultRes.body.totalGames).toBe(1);
    expect(vaultRes.body.games[0].snapshotCount).toBe(2);
    const snapIds = vaultRes.body.games[0].snapshots.map((s: { snapshotId: string }) => s.snapshotId);
    expect(snapIds).not.toContain(snap1Id);
    expect(snapIds).toContain(snap2Id);

    // 5. Restore snap2 over current VERSION_3 -> local file rolls back to VERSION_2
    const restoreRes = await request(agent.app)
      .post('/api/local/restore')
      .send({ appId: '374320', snapshotId: snap2Id })
      .expect(200);
    expect(restoreRes.body.safetyBackupPath).toBeTruthy();

    const restoredText = await fsp.readFile(saveFile, 'utf8');
    expect(restoredText).toBe('SAVE_STATE_VERSION_2');
  });
});
