variable "AUTH_TAG" {
  default = "stargate-auth:local"
}
group "default" {
  targets = ["auth"]
}
target "auth" {
  context = "."
  dockerfile = "apps/auth/Dockerfile"
  tags = [AUTH_TAG]
}
