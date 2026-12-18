import { Suspense } from "react";
import { AuthScreen } from "@/components/app/AuthScreen";

export const metadata = { title: "가입" };

export default function SignupPage() {
  return (
    <Suspense>
      <AuthScreen mode="signup" />
    </Suspense>
  );
}
