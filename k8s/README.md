# Kubernetes deployment

This directory contains environment-specific examples for testing, staging,
and production.

Version rules:

- Use `APP_VERSION=vMAJOR.MINOR.PATCH` (for example `v0.0.1`).
- Set `APP_ENV` to `testing`, `staging`, or `production`.
- Keep credentials in a Kubernetes `Secret`; keep release/environment values
  in a `ConfigMap`.

Apply the namespace, one environment ConfigMap, a reviewed Secret, and the
workloads:

```bash
kubectl apply -f k8s/namespace.yaml

# Choose one environment:
kubectl apply -f k8s/configmap-testing.yaml
# kubectl apply -f k8s/configmap-staging.yaml
# kubectl apply -f k8s/configmap-production.yaml

cp k8s/secret.example.yaml /tmp/tfgen-secret.yaml
# Edit /tmp/tfgen-secret.yaml and replace every CHANGE_ME value.
kubectl apply -f /tmp/tfgen-secret.yaml

kubectl apply -f k8s/backend-deployment.yaml
kubectl apply -f k8s/frontend-deployment.yaml
kubectl apply -f k8s/services.yaml
```

To update a release, first build/push the matching backend/frontend image
tags, then update `APP_VERSION` in the selected ConfigMap and the image tags
in both Deployments. The running backend and frontend expose the selected
value in `/api/health` and `/runtime-config.js`, respectively.

Do not commit a real `k8s/secret.yaml`. The example file contains only
placeholders and must be replaced or generated separately in a secret manager.
