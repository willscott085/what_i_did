import { http, HttpResponse } from "msw";

/** What the xAI API answers with. The app calls no other outside service. */
export function xaiReply(content: string) {
  return HttpResponse.json({ choices: [{ message: { content } }] });
}

export const XAI_URL = "https://api.x.ai/v1/chat/completions";

export const handlers = [http.post(XAI_URL, () => xaiReply("A mocked reply"))];
