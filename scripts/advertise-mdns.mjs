#!/usr/bin/env node
/**
 * advertise-mdns.mjs — publish the VoxClone Studio dev stack via mDNS/DNS-SD
 *
 * Advertises service `_voxclone._tcp` (name "VoxClone Studio") on port 3200 so
 * the Android thin client can discover the PC without manual IP entry
 * (NsdManager browse on the tablet). Managed by scripts/dev-stack.ps1 like the
 * app and Pocket: start launches it detached, stop kills it, ensure restarts
 * it when the process is gone. Its health check is process-based — a UDP
 * multicast advertisement has no connection state to probe.
 *
 * Kill scope (dev-stack.ps1): only node processes whose command line contains
 * this script's filename. Never broader.
 *
 * Logs one line to stdout on start; survives quiet periods by itself
 * (bonjour-service answers queries and refreshes records internally).
 */

import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';

const require = createRequire(import.meta.url);
// bonjour-service is CommonJS; createRequire keeps this ESM-clean.
const { Bonjour } = require('bonjour-service');

const PORT = 3200;
const SERVICE_TYPE = 'voxclone';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/**
 * Pick the IPv4 of the interface that owns the default route.
 *
 * Announcing every adapter breaks multi-homed machines: this PC also has a
 * VirtualBox host-only adapter (192.168.56.1), and the tablet's NSD resolver
 * can pick that unreachable address and "successfully" resolve to nothing.
 * Binding to the uplink interface announces exactly one address — the one a
 * device on the same LAN can actually reach. Falls back to unrestricted
 * advertising if the lookup fails.
 */
function pickUplinkAddress() {
    try {
        const alias = execFileSync('powershell.exe', [
            '-NoProfile', '-Command',
            "(Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric | Select-Object -First 1).InterfaceAlias",
        ], { encoding: 'utf8', timeout: 15000 }).trim();
        if (!alias) return null;
        const ip = execFileSync('powershell.exe', [
            '-NoProfile', '-Command',
            "(Get-NetIPAddress -InterfaceAlias '" + alias.replace(/'/g, "''") + "' -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '169.254*' } | Select-Object -First 1).IPAddress",
        ], { encoding: 'utf8', timeout: 15000 }).trim();
        return /^(\d+\.){3}\d+$/.test(ip) ? { alias, ip } : null;
    } catch {
        return null;
    }
}

const uplink = pickUplinkAddress();

// bonjour-service builds its A/AAAA records from os.networkInterfaces() at
// publish time and offers no filter, so a multi-homed PC would announce every
// adapter's address — including the VirtualBox host-only IP the tablet cannot
// reach. Scope the enumeration to the uplink for THIS PROCESS ONLY (the
// Windows host's full name is still answered by the OS mDNS stack; we only
// control what our own advertiser claims).
if (uplink) {
    const realNetworkInterfaces = os.networkInterfaces.bind(os);
    os.networkInterfaces = () => {
        const filtered = {};
        for (const [name, addrs] of Object.entries(realNetworkInterfaces())) {
            const keep = addrs.filter((a) => a.address === uplink.ip);
            if (keep.length > 0) filtered[name] = keep;
        }
        return filtered;
    };
}

const bonjour = new Bonjour(uplink ? { interface: uplink.ip } : {});
const service = bonjour.publish({
  name: 'VoxClone Studio',
  type: SERVICE_TYPE,
  port: PORT,
  // Dedicated SRV target instead of os.hostname(): Windows' own mDNS stack
  // also answers for the machine hostname and includes every adapter address
  // (e.g. the VirtualBox host-only IP), which the tablet could pick and fail
  // on. A name only this process answers for can't cross wires that way.
  host: 'voxclone-pc',
  txt: { ver: pkg.version, app: 'voxclone-studio' },
});service.on('up', () => {
    const iface = uplink ? ` on ${uplink.alias} (${uplink.ip})` : ' on all interfaces';
    console.log(`[mdns] advertising _${SERVICE_TYPE}._tcp "VoxClone Studio" on port ${PORT} (ver ${pkg.version})${iface}`);
});

// Clean shutdown so dev-stack stop doesn't leave a stale record until TTL.
function shutdown() {
  try {
    service.stop(() => bonjour.destroy());
  } catch {
    /* best effort */
  }
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
