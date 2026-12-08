{{- define "auth.name" -}}
{{- default .Release.Name .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- define "auth.environment" -}}
envFrom:
  - secretRef:
      name: {{ required "existingSecret is required" .root.Values.existingSecret }}
{{- $sources := concat (.root.Values.envFrom | default list) (.extraSources | default list) }}
{{- with $sources }}
  {{- toYaml . | nindent 2 }}
{{- end }}
env:
{{- $env := mergeOverwrite (dict "AUTH_HOST" "0.0.0.0" "AUTH_PORT" "9528") (.root.Values.env | default dict) (.overrides | default dict) }}
  - name: AUTH_HOST
    value: {{ $env.AUTH_HOST | quote }}
  - name: AUTH_PORT
    value: {{ $env.AUTH_PORT | quote }}
{{- range $key, $value := omit $env "AUTH_HOST" "AUTH_PORT" }}
  - name: {{ $key }}
    value: {{ $value | quote }}
{{- end }}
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
