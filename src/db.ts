import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";
import { getEnv } from "./env";

let client: PrismaClient | null = null;

export function db(): PrismaClient {
  if (!client) {
    const adapter = new PrismaPg({ connectionString: getEnv().DATABASE_URL });
    client = new PrismaClient({ adapter });
  }
  return client;
}
