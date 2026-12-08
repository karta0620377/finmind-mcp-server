
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

interface Env {
  FINMIND_TOKEN: string;
}

interface FinMindRow {
  date?: string;
  stock_id?: string;
  close?: number | string;
  [key: string]: unknown;
}

interface FinMindResponse {
  msg?: string;
  status?: number;
  data?: FinMindRow[];
}

function createServer(token: string) {
  const server = new McpServer({
    name: "finmind-mcp-server",
    version: "1.0.0",
  });

  server.registerTool(
    "query_dataset",
    {
      description:
        "Query FinMind TaiwanStockPrice daily stock prices. Returns actual API data, including date, open, max, min, close and trading volume. Maximum date range: 90 days.",
      inputSchema: {
        dataset: z.literal("TaiwanStockPrice"),
        data_id: z.string().regex(/^[A-Za-z0-9]{2,10}$/),
        start_date: z.string().date(),
        end_date: z.string().date(),
      },
    },
    async ({ dataset, data_id, start_date, end_date }) => {
      if (!token) {
        throw new Error("FINMIND_TOKEN is not configured.");
      }

      if (start_date > end_date) {
        throw new Error("start_date must not be later than end_date.");
      }

      const start = new Date(`${start_date}T00:00:00Z`);
      const end = new Date(`${end_date}T00:00:00Z`);

      const days =
        (end.getTime() - start.getTime()) /
        (1000 * 60 * 60 * 24);

      if (days > 90) {
        throw new Error("Date range cannot exceed 90 days.");
      }

      const url = new URL(
        "https://api.finmindtrade.com/api/v4/data"
      );

      url.searchParams.set("dataset", dataset);
      url.searchParams.set("data_id", data_id);
      url.searchParams.set("start_date", start_date);
      url.searchParams.set("end_date", end_date);

      const response = await fetch(url.toString(), {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(15000),
      });

      if (!response.ok) {
        throw new Error(
          `FinMind HTTP error: ${response.status}`
        );
      }

      const result =
        (await response.json()) as FinMindResponse;

      if (!Array.isArray(result.data)) {
        throw new Error(
          `FinMind returned an unexpected response: ${
            result.msg ?? "No data array"
          }`
        );
      }

      // Data validation: checks 1, 2, 3
      const rows = result.data.map((row) => {
        const close = Number(row.close);

        const checks = {
          close_valid:
            Number.isFinite(close) && close > 0,

          date_valid:
            typeof row.date === "string" &&
            row.date >= start_date &&
            row.date <= end_date,

          stock_id_valid:
            row.stock_id === data_id,
        };

        const errors: string[] = [];

        if (!checks.close_valid) {
          errors.push(
            "Invalid or unpublished close price"
          );
        }

        if (!checks.date_valid) {
          errors.push(
            "Date is missing or outside the requested range"
          );
        }

        if (!checks.stock_id_valid) {
          errors.push(
            "Stock ID does not match the requested ID"
          );
        }

        return {
          ...row,
          validation: {
            ...checks,
            valid: errors.length === 0,
            errors,
          },
        };
      });

      const invalidRowCount = rows.filter(
        (row) => !row.validation.valid
      ).length;

      // Data completeness: check 6
      const emptyDataWarning = rows.length === 0;

      const output = {
        source: "FinMind API",
        dataset,
        data_id,
        start_date,
        end_date,

        row_count: rows.length,
        invalid_row_count: invalidRowCount,

        status:
          invalidRowCount > 0
            ? "invalid"
            : emptyDataWarning
              ? "warning"
              : "valid",

        warnings: emptyDataWarning
          ? [
              "No data returned. This may be a non-trading day or unpublished data.",
            ]
          : [],

        note:
          invalidRowCount > 0
            ? "Some rows failed validation. Review validation.errors before using the data."
            : emptyDataWarning
              ? "No rows returned. Check whether the requested date range contains trading days."
              : "All returned rows passed validation.",

        data: rows,
      };

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(output, null, 2),
          },
        ],
      };
    }
  );

  return server;
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext
  ) {
    const url = new URL(request.url);

    if (url.pathname === "/") {
      return new Response(
        "FinMind MCP Server is running."
      );
    }

    if (url.pathname !== "/mcp") {
      return new Response("Not Found", {
        status: 404,
      });
    }

    const handler = createMcpHandler(() =>
      createServer(env.FINMIND_TOKEN)
    );

    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
