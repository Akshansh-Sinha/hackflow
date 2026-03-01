import { exec } from 'child_process';
import { promisify } from 'util';
import fetch from 'node-fetch';
import { v4 as uuid } from 'uuid';

const execAsync = promisify(exec);

export async function buildAndHealthCheck(workspacePath, projectId) {
  const imageName = `autoship-${projectId}`;
  // build the docker image with a reasonable timeout (5 minutes)
  await execAsync(
    `cd "${workspacePath}" && docker build -t ${imageName} .`,
    { timeout: 300000 }
  );

  const containerName = `${imageName}-${uuid()}`;
  let containerId;
  try {
    // run container detached, publish all exposed ports
    const { stdout: runOut } = await execAsync(
      `docker run -d --rm -P --name ${containerName} ${imageName}`,
      { timeout: 120000 }
    );
    containerId = runOut.trim();

    // give container a few seconds to come up
    await new Promise(r => setTimeout(r, 5000));

    // discover mapped port for 8000 (FastAPI default)
    const { stdout: portOut } = await execAsync(`docker port ${containerName} 8000`);
    const match = portOut.trim().match(/:(\d+)$/);
    if (!match) {
      throw new Error(`unable to determine mapped port from output: ${portOut}`);
    }
    const port = match[1];
    const url = `http://localhost:${port}/health`;

    const res = await fetchWithTimeout(url, {}, 10000);
    if (res.status !== 200) {
      throw new Error(`health endpoint returned ${res.status}`);
    }
  } finally {
    // stop container if it's still running
    if (containerId) {
      try {
        await execAsync(`docker stop ${containerName}`, { timeout: 30000 });
      } catch {
        // ignore
      }
    }
    // remove image to keep local environment clean
    try {
      await execAsync(`docker rmi ${imageName}`, { timeout: 30000 });
    } catch {
      // ignore
    }
  }
}

export function fetchWithTimeout(url, options = {}, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const id = setTimeout(() => {
      controller.abort();
      reject(new Error('Fetch timeout'));
    }, timeout);
    fetch(url, { ...options, signal: controller.signal })
      .then(res => {
        clearTimeout(id);
        resolve(res);
      })
      .catch(err => {
        clearTimeout(id);
        reject(err);
      });
  });
}