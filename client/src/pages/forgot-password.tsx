import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { Loader2, ArrowLeft, Info } from "lucide-react";
import { Link } from "wouter";

export default function ForgotPasswordPage() {
  const { toast } = useToast();
  const [email, setEmail] = useState("");
  const [submitted, setSubmitted] = useState(false);

  const forgotMutation = useMutation({
    mutationFn: async () => {
      if (!email.trim()) throw new Error("Please enter your email address");
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || "Something went wrong");
      }
      return res.json();
    },
    // AUTH-1: the link goes only to the inbox; the page never shows it.
    onSuccess: () => setSubmitted(true),
    onError: (error: Error) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  return (
    <div className="min-h-screen flex items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="flex items-center justify-center gap-2 mb-2">
            <img src="/logo.png" alt="Drivorata" className="h-7 w-7" />
            <span className="font-bold text-lg">Drivorata</span>
          </div>
          <CardTitle data-testid="text-forgot-title">
            {submitted ? "Check your email" : "Forgot Password"}
          </CardTitle>
          <CardDescription>
            {submitted
              ? "If an account uses that email, we've sent it a link to set a new password. The link works for 1 hour."
              : "Enter your email and we'll send you a link to set a new password."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {submitted ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-muted-foreground justify-center">
                <Info className="h-5 w-5" />
                <span className="text-sm">No email after a few minutes? Check spam, then try again.</span>
              </div>
              <Button
                variant="outline"
                className="w-full"
                onClick={() => setSubmitted(false)}
                data-testid="button-try-again"
              >
                Try again
              </Button>
              <div className="text-center">
                <Link href="/login">
                  <Button variant="ghost" className="gap-2" data-testid="button-back-to-login">
                    <ArrowLeft className="h-4 w-4" />
                    Back to Login
                  </Button>
                </Link>
              </div>
            </div>
          ) : (
            <form
              onSubmit={(e) => { e.preventDefault(); forgotMutation.mutate(); }}
              className="space-y-4"
            >
              <div className="space-y-2">
                <Label htmlFor="forgot-email">Email Address</Label>
                <Input
                  id="forgot-email"
                  type="email"
                  placeholder="you@example.com"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  data-testid="input-forgot-email"
                />
              </div>
              <Button
                type="submit"
                className="w-full"
                disabled={forgotMutation.isPending}
                data-testid="button-forgot-submit"
              >
                {forgotMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                Generate Reset Link
              </Button>
              <div className="text-center">
                <Link href="/login">
                  <Button variant="ghost" className="gap-2" data-testid="button-back-to-login-form">
                    <ArrowLeft className="h-4 w-4" />
                    Back to Login
                  </Button>
                </Link>
              </div>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
