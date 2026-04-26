import cookieParser from "cookie-parser";
import express, { NextFunction, Request, Response } from "express";
import path from "node:path";
import { AppDb } from "./db";
import { ClaimEvidenceInput, FoundItemInput, ReviewRequest, SessionUser } from "../shared/types";

type AuthedRequest = Request & { user?: SessionUser };

const SESSION_COOKIE = "claimpost-session";

async function main(): Promise<void> {
  const db = await AppDb.create();
  const app = express();
  const port = Number(process.env.PORT ?? 3000);
  const publicDir = path.join(process.cwd(), "dist", "public");

  app.use(express.json());
  app.use(cookieParser());

  app.use((request: AuthedRequest, _response, next) => {
    const token = request.cookies?.[SESSION_COOKIE];
    if (typeof token === "string" && token.length > 0) {
      request.user = db.getUserBySession(token) ?? undefined;
    }
    next();
  });

  const requireAuth = (request: AuthedRequest, response: Response, next: NextFunction) => {
    if (!request.user) {
      response.status(401).json({ error: "Unauthorized" });
      return;
    }
    next();
  };

  app.get("/api/health", (_request, response) => {
    response.json({ ok: true, service: "claimpost" });
  });

  app.post("/api/login", (request, response) => {
    const email = String(request.body?.email ?? "").trim().toLowerCase();
    const password = String(request.body?.password ?? "");
    const user = db.login(email, password);

    if (!user) {
      response.status(401).json({ error: "Invalid credentials" });
      return;
    }

    const token = db.createSession(user.id);
    response.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      maxAge: 1000 * 60 * 60 * 8,
      sameSite: "lax",
    });
    response.json({ user });
  });

  app.post("/api/logout", (request, response) => {
    const token = String(request.cookies?.[SESSION_COOKIE] ?? "");
    if (token) {
      db.deleteSession(token);
    }
    response.clearCookie(SESSION_COOKIE);
    response.status(204).send();
  });

  app.get("/api/session", (request: AuthedRequest, response) => {
    response.json({ user: request.user ?? null });
  });

  app.get("/api/workspace", requireAuth, (request: AuthedRequest, response) => {
    response.json(db.getWorkspace(request.user!.id));
  });

  app.post("/api/items", requireAuth, (request: AuthedRequest, response) => {
    try {
      response.status(201).json(db.createFoundItem(request.user!.id, request.body as FoundItemInput));
    } catch (error) {
      response.status(400).json({ error: getErrorMessage(error) });
    }
  });

  app.post("/api/claims", requireAuth, (request: AuthedRequest, response) => {
    try {
      const itemId = Number(request.body?.itemId);
      response.status(201).json(db.createClaim(request.user!.id, itemId, request.body as ClaimEvidenceInput));
    } catch (error) {
      response.status(400).json({ error: getErrorMessage(error) });
    }
  });

  app.put("/api/claims/:claimId", requireAuth, (request: AuthedRequest, response) => {
    try {
      response.json(db.updateClaimEvidence(request.user!.id, Number(request.params.claimId), request.body as ClaimEvidenceInput));
    } catch (error) {
      response.status(400).json({ error: getErrorMessage(error) });
    }
  });

  app.post("/api/claims/:claimId/review", requireAuth, (request: AuthedRequest, response) => {
    try {
      const payload = request.body as ReviewRequest;
      response.json(
        db.reviewClaim(
          request.user!.id,
          Number(request.params.claimId),
          payload.action,
          String(payload.note ?? ""),
          Number(payload.holdHours ?? 48),
        ),
      );
    } catch (error) {
      response.status(400).json({ error: getErrorMessage(error) });
    }
  });

  app.post("/api/holds/:holdId/reminder", requireAuth, (request: AuthedRequest, response) => {
    try {
      response.json(db.sendHoldReminder(request.user!.id, Number(request.params.holdId)));
    } catch (error) {
      response.status(400).json({ error: getErrorMessage(error) });
    }
  });

  app.post("/api/holds/:holdId/pickup", requireAuth, (request: AuthedRequest, response) => {
    try {
      response.json(db.completePickup(request.user!.id, Number(request.params.holdId)));
    } catch (error) {
      response.status(400).json({ error: getErrorMessage(error) });
    }
  });

  app.use(express.static(publicDir));
  app.get(/^(?!\/api).*/, (_request, response) => {
    response.sendFile(path.join(publicDir, "index.html"));
  });

  app.listen(port, () => {
    console.log(`ClaimPost listening on http://localhost:${port}`);
  });
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown server error";
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
