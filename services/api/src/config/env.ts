import { z } from "zod";

type Source = Record<string, string | undefined>;

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const optionalString = z.preprocess(
  emptyToUndefined,
  z.string({ error: "must be a string" }).optional(),
);

const requiredUrl = (protocols: RegExp, description: string) =>
  z
    .string({ error: "is required" })
    .min(1, "is required")
    .regex(protocols, `must be a ${description} URL`);

const dashboardUrl = (name: string) =>
  z.preprocess(
    emptyToUndefined,
    z
      .string({ error: `${name} must be a valid URL.` })
      .refine((value) => URL.canParse(value), `${name} must be a valid URL.`)
      .optional(),
  );

const port = z
  .preprocess(emptyToUndefined, z.string().optional())
  .transform((value, ctx) => {
    const parsed = Number(value ?? 4000);

    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
      ctx.issues.push({
        code: "custom",
        message: "PORT must be an integer between 1 and 65535.",
        input: value,
      });
      return z.NEVER;
    }

    return parsed;
  });

const trustProxy = z
  .string()
  .optional()
  .transform((value, ctx): boolean | number | string => {
    const trimmed = value?.trim() ?? "";

    if (trimmed === "" || trimmed === "false" || trimmed === "0") {
      return false;
    }

    if (/^true$/i.test(trimmed)) {
      ctx.issues.push({
        code: "custom",
        message:
          "TRUST_PROXY=true trusts any client-supplied X-Forwarded-For; use a hop count or subnet list",
        input: value,
      });
      return z.NEVER;
    }

    if (/^\d+$/.test(trimmed)) {
      return Number(trimmed);
    }

    return trimmed;
  });

const requiredToStart = z.object({
  DATABASE_URL: requiredUrl(
    /^postgres(ql)?:\/\//,
    "postgres:// or postgresql://",
  ),
  REDIS_URL: requiredUrl(/^rediss?:\/\//, "redis:// or rediss://"),
});

const optionalFeatures = z.object({
  PORT: port,
  NODE_ENV: z.preprocess(
    emptyToUndefined,
    z.string({ error: "must be a string" }).default("development"),
  ),
  TRUST_PROXY: trustProxy,
  RABBITMQ_URL: z.preprocess(
    emptyToUndefined,
    z
      .string({ error: "must be a string" })
      .regex(/^amqps?:\/\//, "must be an amqp:// or amqps:// URL")
      .optional(),
  ),
  REFUND_RECONCILIATION_MODE: z.preprocess(
    emptyToUndefined,
    z
      .enum(["off", "detect", "on"], {
        error: "must be one of off, detect, on",
      })
      .default("detect"),
  ),
  ORPHAN_PAYMENT_DETECTION_MODE: z.preprocess(
    emptyToUndefined,
    z
      .enum(["off", "detect"], { error: "must be one of off, detect" })
      .default("detect"),
  ),
  OUTBOX_MODE: z.preprocess(
    emptyToUndefined,
    z
      .enum(["off", "shadow", "on"], {
        error: "must be one of off, shadow, on",
      })
      .default("off"),
  ),
  STRIPE_EVENT_INBOX: z.preprocess(
    emptyToUndefined,
    z
      .enum(["off", "shadow", "on"], {
        error: "must be one of off, shadow, on",
      })
      .default("off"),
  ),
  CRON_LEADER: z.preprocess(
    emptyToUndefined,
    z
      .enum(["off", "shadow", "on"], {
        error: "must be one of off, shadow, on",
      })
      .default("off"),
  ),
  EXTERNAL_CALL_RETRIES: z.preprocess(
    emptyToUndefined,
    z.enum(["on", "off"], { error: "must be one of on, off" }).default("on"),
  ),
  TELEMETRY_MODE: z.preprocess(
    emptyToUndefined,
    z
      .enum(["off", "console", "otlp"], {
        error: "must be one of off, console, otlp",
      })
      .default("off"),
  ),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.preprocess(
    emptyToUndefined,
    z
      .string({ error: "must be a string" })
      .regex(/^https?:\/\//, "must be an http:// or https:// URL")
      .refine((value) => URL.canParse(value), "must be a valid URL")
      .default("http://127.0.0.1:4318"),
  ),
  TELEMETRY_SERVICE_NAME: z.preprocess(
    emptyToUndefined,
    z
      .string({ error: "must be a string" })
      .regex(
        /^[A-Za-z0-9._-]{1,64}$/,
        "must be 1 to 64 letters, digits, dots, underscores or dashes",
      )
      .default("onemarketplace-api"),
  ),
  CLERK_SECRET_KEY: optionalString,
  IMAGEKIT_PRIVATE_KEY: optionalString,
  STRIPE_SECRET_KEY: optionalString,
  STRIPE_WEBHOOK_SECRET: optionalString,
  STRIPE_CONNECTS_WEBHOOK_SECRET: optionalString,
  STRIPE_IDENTITY_WEBHOOK_SECRET: optionalString,
  DAILY_API_KEY: optionalString,
  DAILY_WEBHOOK_SECRET: optionalString,
  ADMIN_DASHBOARD_PASSWORD: optionalString,
  ADMIN_SESSION_SECRET: optionalString,
  CLIENT_DASHBOARD: dashboardUrl("CLIENT_DASHBOARD"),
  FREELANCER_DASHBOARD: dashboardUrl("FREELANCER_DASHBOARD"),
  AGENCY_DASHBOARD: dashboardUrl("AGENCY_DASHBOARD"),
  ADMIN_DASHBOARD: dashboardUrl("ADMIN_DASHBOARD"),
  LANDING_PAGE: dashboardUrl("LANDING_PAGE"),
});

const describe = (issues: z.core.$ZodIssue[]): string[] =>
  issues.map((issue) => {
    const name = String(issue.path[0] ?? "environment");
    return `- ${name}: ${issue.message}`;
  });

const productionRequired = [
  "CLERK_SECRET_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "STRIPE_CONNECTS_WEBHOOK_SECRET",
  "STRIPE_IDENTITY_WEBHOOK_SECRET",
  "DAILY_API_KEY",
  "DAILY_WEBHOOK_SECRET",
  "IMAGEKIT_PRIVATE_KEY",
  "ADMIN_DASHBOARD_PASSWORD",
  "ADMIN_SESSION_SECRET",
] as const;

const dashboardOriginVariables = [
  "CLIENT_DASHBOARD",
  "FREELANCER_DASHBOARD",
  "AGENCY_DASHBOARD",
  "ADMIN_DASHBOARD",
  "LANDING_PAGE",
] as const;

const MIN_ADMIN_SESSION_SECRET_LENGTH = 32;

const productionIssues = (source: Source): string[] => {
  const issues: string[] = [];

  for (const name of productionRequired) {
    const value = source[name];

    if (!value) {
      issues.push(`- ${name}: is required in production`);
    } else if (value.includes("change-me")) {
      issues.push(`- ${name}: must not be a placeholder value`);
    } else if (
      name === "ADMIN_SESSION_SECRET" &&
      value.length < MIN_ADMIN_SESSION_SECRET_LENGTH
    ) {
      issues.push(
        `- ${name}: must be at least ${MIN_ADMIN_SESSION_SECRET_LENGTH} characters`,
      );
    }
  }

  const provided = dashboardOriginVariables.filter((name) => source[name]);

  if (provided.length === 0) {
    issues.push(
      `- ${dashboardOriginVariables.join(", ")}: at least one dashboard origin is required in production`,
    );
  }

  for (const name of provided) {
    const protocol = URL.canParse(source[name] as string)
      ? new URL(source[name] as string).protocol
      : "";

    if (protocol !== "http:" && protocol !== "https:") {
      issues.push(`- ${name}: must be a valid http(s) URL`);
    }
  }

  return issues;
};

export const parseEnv = (source: Source) => {
  const required = requiredToStart.safeParse(source);
  const optional = optionalFeatures.safeParse(source);

  if (!required.success || !optional.success) {
    const sections: string[] = [];

    if (!required.success) {
      sections.push(
        [
          "Missing or invalid required variables:",
          ...describe(required.error.issues),
        ].join("\n"),
      );
    }

    if (!optional.success) {
      sections.push(
        [
          "Invalid optional variables:",
          ...describe(optional.error.issues),
        ].join("\n"),
      );
    }

    throw new Error(sections.join("\n"));
  }

  if (optional.data.NODE_ENV === "production") {
    const issues = productionIssues(source);

    if (issues.length) {
      throw new Error(["Invalid production variables:", ...issues].join("\n"));
    }
  }

  const r = required.data;
  const o = optional.data;

  return {
    port: o.PORT,
    trustProxy: o.TRUST_PROXY,
    nodeEnv: o.NODE_ENV,
    databaseUrl: r.DATABASE_URL,
    redisUrl: r.REDIS_URL,
    rabbitmqUrl: o.RABBITMQ_URL,
    refundReconciliationMode: o.REFUND_RECONCILIATION_MODE,
    orphanPaymentDetectionMode: o.ORPHAN_PAYMENT_DETECTION_MODE,
    outboxMode: o.OUTBOX_MODE,
    stripeEventInboxMode: o.STRIPE_EVENT_INBOX,
    cronLeader: o.CRON_LEADER,
    externalCallRetries: o.EXTERNAL_CALL_RETRIES,
    telemetryMode: o.TELEMETRY_MODE,
    otlpEndpoint: o.OTEL_EXPORTER_OTLP_ENDPOINT,
    telemetryServiceName: o.TELEMETRY_SERVICE_NAME,
    clerkSecretKey: o.CLERK_SECRET_KEY,
    imageKitPrivateKey: o.IMAGEKIT_PRIVATE_KEY,
    stripeSecretKey: o.STRIPE_SECRET_KEY,
    stripeWebhookSecret: o.STRIPE_WEBHOOK_SECRET,
    stripeConnectsWebhookSecret: o.STRIPE_CONNECTS_WEBHOOK_SECRET,
    stripeIdentityWebhookSecret: o.STRIPE_IDENTITY_WEBHOOK_SECRET,
    dailyApiKey: o.DAILY_API_KEY,
    dailyWebhookSecret: o.DAILY_WEBHOOK_SECRET,
    adminDashboardPassword: o.ADMIN_DASHBOARD_PASSWORD,
    adminSessionSecret: o.ADMIN_SESSION_SECRET,
    freelancerDashboard: o.FREELANCER_DASHBOARD,
    clientDashboard: o.CLIENT_DASHBOARD,
    agencyDashboard: o.AGENCY_DASHBOARD,
    adminDashboard: o.ADMIN_DASHBOARD,
    landingPage: o.LANDING_PAGE,
  } as const;
};

export const env = parseEnv(process.env);
