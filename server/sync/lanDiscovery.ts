import { Bonjour, type Service } from 'bonjour-service';
import type { DiscoveredHub } from '../../shared/types.js';

export class LanDiscoveryService {
  private bonjour: Bonjour | null = null;
  private publishedService: Service | null = null;
  private disabled: boolean;

  constructor(disabled = false) {
    this.disabled = disabled || process.env.PROTON_CLOUD_DISABLE_MDNS === '1';
  }

  startAdvertising(options: {
    hubId: string;
    hubName: string;
    port: number;
  }): void {
    if (this.disabled) return;
    this.stopAdvertising();

    try {
      this.bonjour = new Bonjour();
      this.publishedService = this.bonjour.publish({
        name: `ProtonCloud-${options.hubName}-${options.hubId.slice(0, 6)}`,
        type: 'protoncloud',
        protocol: 'tcp',
        port: options.port,
        txt: {
          hubId: options.hubId,
          hubName: options.hubName,
          platform: process.platform,
          version: '1',
        },
      });
    } catch {
      // Gracefully ignore if multicast/mDNS is unavailable
      this.bonjour = null;
      this.publishedService = null;
    }
  }

  stopAdvertising(): void {
    try {
      this.publishedService?.stop?.();
    } catch {
      // ignore
    }
    try {
      this.bonjour?.destroy();
    } catch {
      // ignore
    }
    this.publishedService = null;
    this.bonjour = null;
  }

  async discoverHubs(timeoutMs = 2000): Promise<DiscoveredHub[]> {
    if (this.disabled) return [];

    return new Promise((resolve) => {
      const found = new Map<string, DiscoveredHub>();
      let scanner: Bonjour | null = null;

      try {
        scanner = new Bonjour();
        const browser = scanner.find({ type: 'protoncloud', protocol: 'tcp' }, (service) => {
          const ipv4 = (service.addresses ?? []).filter((a) => !a.includes(':'));
          const primaryHost = ipv4[0] || service.host;
          if (!primaryHost) return;
          const txt = (service.txt ?? {}) as Record<string, string>;
          const key = txt.hubId || `${primaryHost}:${service.port}`;

          found.set(key, {
            name: txt.hubName || service.name,
            host: service.host,
            addresses: ipv4.length > 0 ? ipv4 : [primaryHost],
            port: service.port,
            url: `http://${primaryHost}:${service.port}`,
            hubId: txt.hubId,
            platform: txt.platform,
          });
        });

        setTimeout(() => {
          try {
            browser.stop();
            scanner?.destroy();
          } catch {
            // ignore
          }
          resolve(Array.from(found.values()));
        }, timeoutMs);
      } catch {
        try {
          scanner?.destroy();
        } catch {
          // ignore
        }
        resolve([]);
      }
    });
  }
}
