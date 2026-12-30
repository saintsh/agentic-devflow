import { startMacosRunnerAgent } from "./index.js";

const port = Number(process.env.AOS_RUNNER_PORT ?? 4320);
startMacosRunnerAgent(port)
  .then(({ url }) => {
    console.log(`ClientAgentOS macOS/Tier-1 Runner Agent listening on ${url}`);
    console.log(`  Devices : ${url}/devices`);
    console.log(`  Plan    : ${url}/plan`);
  })
  .catch((err) => {
    console.error("Failed to start macOS Runner Agent:", err);
    process.exit(1);
  });
