import type { Response } from 'express';
import type { ActivityLogEntry, SyncJobEvent } from '../../shared/types.js';

export class EventBus {
  private clients = new Set<Response>();
  private recentJobs: SyncJobEvent[] = [];

  addClient(res: Response): void {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    this.clients.add(res);
    // Send recent jobs snapshot on connect
    res.write(`event: init\ndata: ${JSON.stringify({ recentJobs: this.recentJobs })}\n\n`);

    const keepAlive = setInterval(() => {
      if (res.writableEnded) {
        clearInterval(keepAlive);
        return;
      }
      res.write(': ping\n\n');
    }, 25_000);

    res.on('close', () => {
      clearInterval(keepAlive);
      this.clients.delete(res);
    });
  }

  emitJob(event: SyncJobEvent): void {
    const idx = this.recentJobs.findIndex((j) => j.jobId === event.jobId);
    if (idx >= 0) {
      this.recentJobs[idx] = event;
    } else {
      this.recentJobs.unshift(event);
      if (this.recentJobs.length > 25) {
        this.recentJobs = this.recentJobs.slice(0, 25);
      }
    }

    const payload = `event: job\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of this.clients) {
      if (!client.writableEnded) {
        client.write(payload);
      }
    }
  }

  emitActivity(entry: ActivityLogEntry): void {
    const payload = `event: activity\ndata: ${JSON.stringify(entry)}\n\n`;
    for (const client of this.clients) {
      if (!client.writableEnded) {
        client.write(payload);
      }
    }
  }

  getActiveJobCount(): number {
    return this.recentJobs.filter((j) => j.status === 'running').length;
  }

  getRecentJobs(): SyncJobEvent[] {
    return this.recentJobs;
  }

  closeAll(): void {
    for (const client of this.clients) {
      if (!client.writableEnded) {
        client.end();
      }
    }
    this.clients.clear();
  }
}
