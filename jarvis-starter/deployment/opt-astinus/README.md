# Approved releases on /opt/astinus

The systemd worker only activates approved, staged releases. It does not update a remote LAN agent. If astinus-lan-agent.service is missing, only Astinus is deployed. An installed but inactive or unexpectedly located unit blocks deployment.

## Activate the new worker once

The timer invokes a root-owned copy outside the checkout. Merging this change alone will not update that copy. From a separate trusted, reviewed checkout, between deployments, back up the installed worker and install the new one before approving the first release containing the agent changes.

```sh
sudo cp -p /usr/local/libexec/astinus-approved-deploy.py /usr/local/libexec/astinus-approved-deploy.py.previous
sudo install -o root -g root -m 0755 jarvis-starter/deployment/opt-astinus/deploy.py /usr/local/libexec/astinus-approved-deploy.py
sudo /usr/bin/python3 -I /usr/local/libexec/astinus-approved-deploy.py --check
```

Check mode never switches code or restarts services. With no approval it reports that and exits. Before upgrading, ensure the existing local agent is running the checked-out release (initial baseline 1.2.0, home control revision 4). The standard unit must run from /opt/astinus/current/jarvis-lan-agent. The astinus account needs read access to /opt/astinus/shared/lan-agent.env with a plain JARVIS_LAN_READ_TOKEN and optional JARVIS_LAN_PORT (default 8790). Keep secrets outside Git. Install iproute2 for /usr/bin/ss.

## Verification and recovery

- Changes to runtime JavaScript or JSON trigger a stop and start around the fast-forward, even without a version bump. Web-only releases verify the existing agent without restarting it.
- Before starting the updated Astinus service, the worker checks the systemd PID, ownership of the IPv4 loopback listener and authenticated /health. A restart must produce a different PID. The version and home control revision must match the approved Git objects.
- The agent reports a startup SHA-256 over server.mjs, security-monitor.mjs and package.json joined with NUL bytes. Keep the two file lists in sync when adding dependencies. Legacy releases without this field use version and revision checks during migration. Once introduced, the fingerprint cannot be removed by a normal upgrade.
- Inspect `sudo journalctl -u astinus-deploy.service -n 50` and /var/lib/astinus-deploy/last-result.json for the outcome and LAN process IDs. A failed activation triggers rollback and health checks. If recovery fails, inspect pending.json and both services before intervening. Do not clear the pending record blindly.

Run `python3 -B -m unittest -v test_deploy.py` from this directory in a development checkout with Node and Git. Tests use a temporary loopback agent and simulate systemd without operating on production services.
