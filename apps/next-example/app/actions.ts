"use server";

import { StargateApiError } from "@36node/stargate-sdk";
import { redirect } from "next/navigation";

import { stargate } from "../lib/stargate";

export async function signInAction(
  _previous: { error: string },
  form: FormData
) {
  const login = form.get("login");
  const password = form.get("password");
  if (typeof login !== "string" || typeof password !== "string") {
    return { error: "请填写账户和密码。" };
  }
  try {
    await stargate().signIn({ login, password });
  } catch (error) {
    return {
      error:
        error instanceof StargateApiError && error.code === "LOGIN_INVALID"
          ? "账户或密码不正确，请重试。"
          : "暂时无法登录，请稍后重试。",
    };
  }
  redirect("/dashboard");
}

export async function signOutAction() {
  await stargate().signOut();
  redirect("/login");
}
