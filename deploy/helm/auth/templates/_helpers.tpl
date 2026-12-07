{{- define "auth.name" -}}
{{- default .Release.Name .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- define "auth.image" -}}
{{- if .Values.image.digest -}}
{{ .Values.image.repository }}@{{ .Values.image.digest }}
{{- else -}}
{{ .Values.image.repository }}:{{ .Values.image.tag }}
{{- end -}}
{{- end -}}
{{- define "auth.labels" -}}
app.kubernetes.io/name: {{ .Values.selectorName }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}
