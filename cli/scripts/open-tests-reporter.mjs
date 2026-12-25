const channel = "fenrir:open-tests";

function send(event) {
  if (!process.send || !process.connected) return;
  // Await delivery before Vitest lets a worker collect a possibly blocking file.
  return new Promise((resolve) => {
    try {
      process.send({ channel, ...event }, () => resolve());
    } catch {
      // The watchdog may have disconnected while this event was being sent.
      resolve();
    }
  });
}

export default class OpenTestsReporter {
  onTestRunStart(specifications) {
    return send({ type: "start", total: specifications.length });
  }

  onTestModuleQueued(module) {
    return send({ type: "queued", id: module.id, path: module.moduleId });
  }

  onTestModuleEnd(module) {
    return send({ type: "finished", id: module.id });
  }

  onTestCaseReady(test) {
    return send({
      type: "test-start",
      file: test.module.id,
      id: test.id,
      name: test.fullName,
    });
  }

  onTestCaseResult(test) {
    return send({ type: "test-end", file: test.module.id, id: test.id });
  }
}
