import { describe, expect, it, vi } from "vitest";
import wranglerConfig from "../../../infra/wrangler.edge.toml?raw";
import { runEdgeSchedulerJobs } from "../src/index.js";
import { EDGE_SCHEDULER_CRONS, runLogisticsSchedulerJobs, settleCompletedRunnerTripBatch } from "../src/logistics/scheduled.js";

function logisticsJobs() {
  return {
    automation: vi.fn(async () => "automation"),
    payoutOutbox: vi.fn(async () => "payout-outbox"),
    sameDayPayouts: vi.fn(async () => "same-day-payouts"),
    weeklyPayouts: vi.fn(async () => "weekly-payouts"),
    finalOrders: vi.fn(async () => "final-orders"),
    demurrage: vi.fn(async () => "demurrage"),
    retention: vi.fn(async () => "retention"),
  };
}

function edgeJobs() {
  return {
    rematches: vi.fn(async () => "rematches"),
    verification: vi.fn(async () => "verification"),
    logistics: vi.fn(async (_cron: string) => "logistics"),
  };
}

function expectJobCalls(jobs: ReturnType<typeof logisticsJobs>, expected: Array<keyof ReturnType<typeof logisticsJobs>>) {
  for (const [name, job] of Object.entries(jobs)) {
    expect(job, name).toHaveBeenCalledTimes(expected.includes(name as keyof typeof jobs) ? 1 : 0);
  }
}

describe("edge scheduler cron configuration", () => {
  it("registers the consolidated frequent and hourly retention triggers", () => {
    const trigger = wranglerConfig.match(/crons\s*=\s*(\[[^\]]+\])/)?.[1];
    expect(trigger).toBeDefined();
    expect(JSON.parse(trigger!)).toEqual([EDGE_SCHEDULER_CRONS.frequent, EDGE_SCHEDULER_CRONS.retention]);
    expect(EDGE_SCHEDULER_CRONS).toEqual({
      frequent: "* * * * *",
      finance: "*/15 * * * *",
      retention: "0 * * * *",
    });
  });
});

describe("logistics scheduler cadence", () => {
  it("keeps automation, final orders, Runner payouts, and pending payout outbox draining frequent", async () => {
    const jobs = logisticsJobs();
    try {
      vi.setSystemTime(new Date("2027-01-15T10:01:00Z"));
      await runLogisticsSchedulerJobs(EDGE_SCHEDULER_CRONS.frequent, jobs);
      expectJobCalls(jobs, ["automation", "payoutOutbox", "sameDayPayouts", "finalOrders"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("includes finance in the frequent trigger only at fifteen-minute boundaries", async () => {
    const jobs = logisticsJobs();
    try {
      vi.setSystemTime(new Date("2027-01-15T10:00:00Z"));
      await runLogisticsSchedulerJobs(EDGE_SCHEDULER_CRONS.frequent, jobs);
      expect(jobs.sameDayPayouts).toHaveBeenCalledOnce();
      expect(jobs.weeklyPayouts).toHaveBeenCalledOnce();
      expect(jobs.demurrage).toHaveBeenCalledOnce();
      vi.setSystemTime(new Date("2027-01-15T10:01:00Z"));
      await runLogisticsSchedulerJobs(EDGE_SCHEDULER_CRONS.frequent, jobs);
      expect(jobs.sameDayPayouts).toHaveBeenCalledTimes(2);
      expect(jobs.weeklyPayouts).toHaveBeenCalledOnce();
      expect(jobs.demurrage).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("evaluates weekly payout cycles and demurrage every fifteen minutes", async () => {
    const jobs = logisticsJobs();
    await runLogisticsSchedulerJobs(EDGE_SCHEDULER_CRONS.finance, jobs);
    expectJobCalls(jobs, ["weeklyPayouts", "demurrage"]);
  });

  it("runs retention synchronization only on the hourly trigger", async () => {
    const jobs = logisticsJobs();
    await runLogisticsSchedulerJobs(EDGE_SCHEDULER_CRONS.retention, jobs);
    expectJobCalls(jobs, ["retention"]);
  });

  it("isolates an ineligible completed Trip and continues settling later Trips", async () => {
    const settled: string[] = [];
    const triaged: string[] = [];
    const result = await settleCompletedRunnerTripBatch([
      { assignment_id: "assignment:blocked", trip_id: "trip:blocked" },
      { assignment_id: "assignment:eligible", trip_id: "trip:eligible" },
    ], async (assignmentId) => {
      if (assignmentId === "assignment:blocked") throw new Error("open discrepancy");
      settled.push(assignmentId);
    }, async (trip, reason) => {
      expect(reason).toBe("open discrepancy");
      triaged.push(trip.trip_id);
    });

    expect(result).toEqual({ settled: 1, triaged: 1 });
    expect(settled).toEqual(["assignment:eligible"]);
    expect(triaged).toEqual(["trip:blocked"]);
  });

  it("rejects an unmapped cron instead of running every job class", async () => {
    const jobs = logisticsJobs();
    await expect(runLogisticsSchedulerJobs("*/5 * * * *", jobs)).rejects.toThrow("Unsupported logistics scheduler cron");
    expectJobCalls(jobs, []);
  });
});

describe("edge scheduler dispatch", () => {
  it("keeps rematches and verification on the frequent trigger", async () => {
    const jobs = edgeJobs();
    await runEdgeSchedulerJobs(EDGE_SCHEDULER_CRONS.frequent, jobs);
    expect(jobs.rematches).toHaveBeenCalledOnce();
    expect(jobs.verification).toHaveBeenCalledOnce();
    expect(jobs.logistics).toHaveBeenCalledOnce();
    expect(jobs.logistics).toHaveBeenCalledWith(EDGE_SCHEDULER_CRONS.frequent);
  });

  it.each([EDGE_SCHEDULER_CRONS.finance, EDGE_SCHEDULER_CRONS.retention])(
    "dispatches only logistics work for the slower %s trigger",
    async (cron) => {
      const jobs = edgeJobs();
      await runEdgeSchedulerJobs(cron, jobs);
      expect(jobs.rematches).not.toHaveBeenCalled();
      expect(jobs.verification).not.toHaveBeenCalled();
      expect(jobs.logistics).toHaveBeenCalledOnce();
      expect(jobs.logistics).toHaveBeenCalledWith(cron);
    },
  );
});
