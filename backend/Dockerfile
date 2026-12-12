FROM ubuntu:latest AS build

WORKDIR /app

RUN apt-get update && apt-get install -y openjdk-25-jdk maven

COPY . .
RUN mkdir -p /root/.m2 && printf '<settings><mirrors><mirror><id>gcs</id><url>https://maven-central.storage-download.googleapis.com/maven2</url><mirrorOf>central</mirrorOf></mirror></mirrors></settings>' > /root/.m2/settings.xml \ && mvn clean package -DskipTests -U -e

FROM eclipse-temurin:25-jre

WORKDIR /app
EXPOSE 8080

COPY --from=build /app/target/*.jar app.jar

ENTRYPOINT ["java", "-jar", "app.jar"]
