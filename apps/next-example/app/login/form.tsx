"use client";

import { useActionState } from "react";

import { signInAction } from "../actions";

export function LoginForm() {
  const [state, action, pending] = useActionState(signInAction, { error: "" });
  return (
    <form action={action}>
      <label htmlFor="login">用户名、邮箱或手机号</label>
      <input autoComplete="username" id="login" name="login" required />
      <label htmlFor="password">密码</label>
      <input
        autoComplete="current-password"
        id="password"
        name="password"
        required
        type="password"
      />
      {Boolean(state.error) && <p role="alert">{state.error}</p>}
      <button disabled={pending} type="submit">
        {pending ? "正在登录…" : "登录"}
      </button>
    </form>
  );
}
