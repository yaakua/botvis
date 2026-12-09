# syntax=docker/dockerfile:1

FROM golang:1.26-alpine AS builder
WORKDIR /src

COPY go.mod go.sum ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/botvis-relay ./cmd/botvis-relay

FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata
COPY --from=builder /out/botvis-relay /usr/local/bin/botvis-relay

ENV RELAY_REGION=global \
    RELAY_LABEL=海外 \
    RELAY_LISTEN_ADDR=:8080

EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/botvis-relay"]
