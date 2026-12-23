// Start the Library's private node at login.
//
// This is a node script, not a shell script, on purpose: macOS will not let a
// login service run /bin/sh on a script kept in Documents, Desktop or
// Downloads ("Operation not permitted"), but it lets node, once node has
// been allowed into that folder.
//
// After a restart of the Mac the node's process numbers on file are stale and
// may by now belong to some other program: forget any whose port is not
// answering before starting.
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';

const home = path.resolve(import.meta.dirname, '../../library/private-node');
const listening = port => new Promise(done => {
    const socket = connect({ host: '127.0.0.1', port: Number(port) });
    socket.once('connect', () => { socket.destroy(); done(true); }).once('error', () => done(false));
});
if (!await listening(process.env.LIBRARY_IPFS_PORT || 5311)) rmSync(path.join(home, 'data/dev/ipfs.pid'), { force: true });
if (!await listening(process.env.LIBRARY_GATEKEEPER_PORT || 4324)) rmSync(path.join(home, 'data/dev/gk.pid'), { force: true });
execFileSync('/bin/sh', ['./dev-local.sh', 'start'], { cwd: home, stdio: 'inherit' });
