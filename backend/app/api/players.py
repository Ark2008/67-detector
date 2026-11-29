import uuid

from fastapi import APIRouter, HTTPException, Response, status

from app.dependencies import RegistryDep, RepositoryDep
from app.repositories.game import NameTakenError, PlayerData
from app.schemas.api import PlayerCreateRequest, PlayerResponse, PlayerUpdateRequest

router = APIRouter(tags=["players"])


@router.post(
    "/players",
    response_model=PlayerResponse,
    responses={status.HTTP_201_CREATED: {"model": PlayerResponse, "description": "Создан новый игрок"}},
)
async def create_player(
    body: PlayerCreateRequest, response: Response, repository: RepositoryDep
) -> PlayerResponse:
    """Вход по имени. Идемпотентно: если игрок с таким именем уже есть, возвращается он."""
    player, created = await repository.get_or_create_player(body.name)
    response.status_code = status.HTTP_201_CREATED if created else status.HTTP_200_OK
    return player_response(player)


@router.patch("/players/{player_id}", response_model=PlayerResponse)
async def rename_player(
    player_id: uuid.UUID, body: PlayerUpdateRequest, repository: RepositoryDep
) -> PlayerResponse:
    """Смена имени. Своё же имя в другом регистре разрешено — меняется только написание."""
    try:
        player = await repository.rename_player(player_id, body.name)
    except NameTakenError:
        raise HTTPException(status.HTTP_409_CONFLICT, "name_taken") from None
    if player is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "player_not_found")
    return player_response(player)


@router.delete("/players/{player_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_player(player_id: uuid.UUID, repository: RepositoryDep, registry: RegistryDep) -> Response:
    """Удаление профиля. Активные сессии завершаются (stopped), сокет получает `session_state`."""
    stopped = await repository.delete_player(player_id)
    if stopped is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "player_not_found")
    await registry.close_sessions(stopped)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def player_response(player: PlayerData) -> PlayerResponse:
    return PlayerResponse(player_id=player.id, name=player.name, created_at=player.created_at)
