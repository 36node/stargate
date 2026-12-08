variable "AUTH_TAG" {
  default = "stargate-auth:local"
}
group "default" {
  targets = ["auth"]
}
target "auth" {
  context = "."
  dockerfile = "apps/stargate/Dockerfile"
  tags = [AUTH_TAG]
}
